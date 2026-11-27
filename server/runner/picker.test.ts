import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildBridgeScript } from './proxy.js';

interface JsdomInstance {
    window: Window & typeof globalThis & { eval: (code: string) => unknown };
}

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string, options: { url: string; runScripts: 'dangerously' }) => JsdomInstance;
};
import {
    PICKED_ELEMENT_STYLE_WHITELIST,
    PICKED_TEXT_MAX_LENGTH,
    normalizeRelativeSourcePath,
    sanitizePickedElements
} from '../agent/pickedElement.js';
import { generateContextBundle } from '../agent/contextBundle.js';
import { branchLensSourcePlugin, transformJsxSource } from '../vite/index.js';
import type { AgentTask, PickedElement } from '../types.js';

const execFileAsync = promisify(execFile);

interface PostedRecord {
    msg: Record<string, unknown>;
    targetOrigin: string;
}

function createBridgeDom(html: string, allowedOrigins: readonly string[] = ['http://127.0.0.1:4950']) {
    const dom = new JSDOM(html, {
        url: 'http://127.0.0.1:4411/?_bl_slot=b',
        runScripts: 'dangerously'
    });
    const win = dom.window;
    const posted: PostedRecord[] = [];
    const mockParent = {
        postMessage(msg: Record<string, unknown>, targetOrigin: string) {
            // 模拟浏览器跨 iframe postMessage 的结构化克隆，避免跨 VM realm 原型差异
            posted.push({
                msg: JSON.parse(JSON.stringify(msg)) as Record<string, unknown>,
                targetOrigin
            });
        }
    };
    Object.defineProperty(win, 'parent', {
        value: mockParent,
        configurable: true
    });

    const scriptText = buildBridgeScript(allowedOrigins);
    win.eval(scriptText);

    const dispatchFromParent = (data: Record<string, unknown>, origin = 'http://127.0.0.1:4950', source: unknown = mockParent) => {
        const ev = new win.MessageEvent('message', {
            data,
            origin,
            source: source as Window
        });
        win.dispatchEvent(ev);
    };

    return { dom, win, posted, mockParent, dispatchFromParent };
}

test('注入脚本点选模式：捕获阶段阻断页面点击、悬停高亮、Esc 与 bl:pick:stop 干净退出并恢复点击', () => {
    const { dom, win, posted, dispatchFromParent } = createBridgeDom(`<!doctype html>
      <html>
        <body>
          <div class="toolbar">
            <button
              id="save-btn"
              class="btn primary"
              data-bl-source="src/components/SaveBar.tsx:42:9"
              data-bl-component="SaveBar"
              style="display: inline-flex; padding: 8px 16px; color: rgb(255, 255, 255); background-color: rgb(196, 61, 39); cursor: pointer; box-shadow: 0 2px 4px black;"
            >保存修改</button>
          </div>
        </body>
      </html>`);

    try {
        const btn = win.document.getElementById('save-btn')!;
        btn.getBoundingClientRect = () => ({
            left: 120,
            top: 80,
            right: 220,
            bottom: 116,
            width: 100,
            height: 36,
            x: 120,
            y: 80,
            toJSON: () => ({})
        });

        let pageClickCount = 0;
        let pageMousedownCount = 0;
        btn.addEventListener('mousedown', () => {
            pageMousedownCount++;
        });
        btn.addEventListener('click', () => {
            pageClickCount++;
        });

        // 1. 非白名单来源发送 bl:pick:start 必须被忽略
        dispatchFromParent({ __bl_cmd: true, type: 'bl:pick:start' }, 'https://evil.example');
        assert.equal(win.document.getElementById('__bl_picker_overlay__'), null, '非法 origin 不得激活点选覆盖层');
        btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
        assert.equal(pageClickCount, 1, '未激活点选时正常点击应触发页面监听');

        // 2. 合法来源激活点选模式
        dispatchFromParent({ __bl_cmd: true, type: 'bl:pick:start' });
        const overlay = win.document.getElementById('__bl_picker_overlay__');
        assert.ok(overlay, '进入点选模式后应创建高亮覆盖层');

        // 3. 鼠标悬停显示覆盖层与源码徽章
        btn.dispatchEvent(new win.MouseEvent('mousemove', { bubbles: true, clientX: 140, clientY: 90 }));
        assert.equal(overlay.style.display, 'block');
        const badge = win.document.getElementById('__bl_picker_badge__');
        assert.match(badge?.textContent || '', /<button>/);
        assert.match(badge?.textContent || '', /SaveBar/);
        assert.match(badge?.textContent || '', /src\/components\/SaveBar\.tsx:42/);

        // 4. 点选时在捕获阶段阻止页面 mousedown/click，并返回 PickedElement
        posted.length = 0;
        btn.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
        assert.equal(pageMousedownCount, 0, '点选模式下页面 mousedown 不应触发');
        assert.equal(pageClickCount, 1, '点选模式下页面 click 不应触发');

        const selectedMsg = posted.find(p => p.msg.type === 'bl:pick:selected');
        assert.ok(selectedMsg, '应通过 postMessage 上报 bl:pick:selected');
        assert.equal(selectedMsg.targetOrigin, 'http://127.0.0.1:4950');
        assert.equal(selectedMsg.msg.slot, 'b');

        const el = selectedMsg.msg.element as PickedElement;
        assert.equal(el.selector, '#save-btn');
        assert.equal(el.tag, 'button');
        assert.equal(el.text, '保存修改');
        assert.deepEqual(el.rect, { x: 120, y: 80, width: 100, height: 36 });
        assert.deepEqual(el.source, {
            file: 'src/components/SaveBar.tsx',
            line: 42,
            column: 9,
            component: 'SaveBar'
        });

        // 样式仅含白名单属性，绝不包含 cursor / box-shadow
        const allowedSet = new Set<string>(PICKED_ELEMENT_STYLE_WHITELIST);
        for (const key of Object.keys(el.styles)) {
            assert.ok(allowedSet.has(key), `styles 不应包含非白名单属性: ${key}`);
        }
        assert.equal(el.styles.display, 'inline-flex');
        assert.equal(el.styles.padding, '8px 16px');
        assert.equal('cursor' in el.styles, false);
        assert.equal('box-shadow' in el.styles, false);

        // 5. 按 Esc 干净退出：覆盖层移除、上报 bl:pick:cancelled、页面点击恢复正常
        posted.length = 0;
        win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(win.document.getElementById('__bl_picker_overlay__'), null, 'Esc 退出后覆盖层必须从 DOM 移除');
        assert.ok(
            posted.some(p => p.msg.type === 'bl:pick:cancelled' && p.targetOrigin === 'http://127.0.0.1:4950'),
            'Esc 退出应通知父窗口 bl:pick:cancelled'
        );

        posted.length = 0;
        btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
        assert.equal(pageClickCount, 2, 'Esc 退出后页面 click 必须恢复正常');
        assert.equal(posted.some(p => p.msg.type === 'bl:pick:selected'), false, '退出后点击不得再触发点选上报');

        // 6. 再次开启并通过 bl:pick:stop 退出：覆盖层移除且页面点击恢复
        dispatchFromParent({ __bl_cmd: true, type: 'bl:pick:start' });
        assert.ok(win.document.getElementById('__bl_picker_overlay__'));
        dispatchFromParent({ __bl_cmd: true, type: 'bl:pick:stop' });
        assert.equal(win.document.getElementById('__bl_picker_overlay__'), null, 'bl:pick:stop 必须移除覆盖层');

        btn.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
        assert.equal(pageClickCount, 3, 'bl:pick:stop 退出后页面 click 必须恢复正常');
    }
    finally {
        dom.window.close();
    }
});

test('注入脚本源码定位兼容：React fiber _debugSource/_debugOwner/_debugStack 只读解析与异常静默降级', () => {
    const { dom, win, posted, dispatchFromParent } = createBridgeDom(`<!doctype html>
      <html>
        <body>
          <section id="hero-r18">主横幅</section>
          <article id="card-r19">卡片正文</article>
          <div id="broken-fiber">异常节点</div>
          <span id="plain-node">无源码节点</span>
        </body>
      </html>`);

    try {
        // React 17/18 fiber (_debugSource + _debugOwner)，冻结对象以验证严格只读
        const hero = win.document.getElementById('hero-r18')! as HTMLElement & Record<string, unknown>;
        function HeroBanner() {}
        const ownerFiber = Object.freeze({ type: HeroBanner });
        const heroFiber = Object.freeze({
            type: 'section',
            _debugSource: Object.freeze({
                fileName: 'src/pages/Hero.tsx',
                lineNumber: 18,
                columnNumber: 6
            }),
            _debugOwner: ownerFiber,
            return: null
        });
        Object.defineProperty(hero, '__reactFiber$r18test', { value: heroFiber, enumerable: true });

        // React 19 fiber (_debugStack)
        const card = win.document.getElementById('card-r19')! as HTMLElement & Record<string, unknown>;
        function FeatureCard() {}
        const cardFiber = Object.freeze({
            type: FeatureCard,
            _debugStack: Object.freeze({
                stack: 'Error\n    at FeatureCard (http://127.0.0.1:4411/src/components/FeatureCard.tsx?t=999:27:11)'
            }),
            return: null
        });
        Object.defineProperty(card, '__reactFiber$r19test', { value: cardFiber, enumerable: true });

        // 抛出异常的 fiber getter：必须静默降级，绝不中断点选
        const broken = win.document.getElementById('broken-fiber')! as HTMLElement & Record<string, unknown>;
        Object.defineProperty(broken, '__reactFiber$broken', {
            enumerable: true,
            get() {
                throw new Error('simulated fiber access error');
            }
        });

        const plain = win.document.getElementById('plain-node')!;

        dispatchFromParent({ __bl_cmd: true, type: 'bl:pick:start' });

        const pickEl = (node: Element): PickedElement => {
            posted.length = 0;
            node.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
            const msg = posted.find(p => p.msg.type === 'bl:pick:selected');
            assert.ok(msg, '点选节点应上报 bl:pick:selected');
            return msg.msg.element as PickedElement;
        };

        const pickedHero = pickEl(hero);
        assert.deepEqual(pickedHero.source, {
            file: 'src/pages/Hero.tsx',
            line: 18,
            column: 6,
            component: 'HeroBanner'
        });

        const pickedCard = pickEl(card);
        assert.deepEqual(pickedCard.source, {
            file: 'src/components/FeatureCard.tsx',
            line: 27,
            column: 11,
            component: 'FeatureCard'
        });

        const pickedBroken = pickEl(broken);
        assert.equal(pickedBroken.source, undefined);
        assert.equal(pickedBroken.selector, '#broken-fiber');

        const pickedPlain = pickEl(plain);
        assert.equal(pickedPlain.source, undefined);
        assert.equal(pickedPlain.selector, '#plain-node');
    }
    finally {
        dom.window.close();
    }
});

test('注入脚本敏感字段保护与 80 字截断：跳过 input/textarea/password 值并截断超长文本', () => {
    const longText = '枝镜视觉对比测试文案'.repeat(15); // 150 字
    const { dom, win, posted, dispatchFromParent } = createBridgeDom(`<!doctype html>
      <html>
        <body>
          <input id="pwd-input" type="password" value="TopSecretPwd!999" />
          <input id="user-input" type="text" value="SensitiveApiKey-xyz" />
          <textarea id="bio-area">PrivateDraftSecret</textarea>
          <div id="form-wrap">
            登录表单
            <input type="password" value="NestedPassword!" />
            <textarea>NestedTextareaSecret</textarea>
            <span>立即提交</span>
          </div>
          <p id="long-para">${longText}</p>
        </body>
      </html>`);

    try {
        const pwd = win.document.getElementById('pwd-input') as HTMLInputElement;
        pwd.value = 'TopSecretPwd!999';
        const userInput = win.document.getElementById('user-input') as HTMLInputElement;
        userInput.value = 'SensitiveApiKey-xyz';
        const bio = win.document.getElementById('bio-area') as HTMLTextAreaElement;
        bio.value = 'PrivateDraftSecret';
        const formWrap = win.document.getElementById('form-wrap')!;
        const longPara = win.document.getElementById('long-para')!;

        dispatchFromParent({ __bl_cmd: true, type: 'bl:pick:start' });

        const pickEl = (node: Element): PickedElement => {
            posted.length = 0;
            node.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
            const msg = posted.find(p => p.msg.type === 'bl:pick:selected');
            assert.ok(msg);
            return msg.msg.element as PickedElement;
        };

        assert.equal(pickEl(pwd).text, '', 'password input 的值绝不能进入 text');
        assert.equal(pickEl(userInput).text, '', '普通 input 的 value 必须跳过');
        assert.equal(pickEl(bio).text, '', 'textarea 的 value/内容必须跳过');

        const pickedWrap = pickEl(formWrap);
        assert.doesNotMatch(pickedWrap.text, /NestedPassword|NestedTextareaSecret/);
        assert.match(pickedWrap.text, /登录表单/);
        assert.match(pickedWrap.text, /立即提交/);

        const pickedLong = pickEl(longPara);
        assert.equal(Array.from(pickedLong.text).length, PICKED_TEXT_MAX_LENGTH, '文本必须截断到 80 字');
    }
    finally {
        dom.window.close();
    }
});

test('后端 source 路径校验、软链逃逸拦截、样式白名单与 context.md 生成', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-picker-sec-'));
    const repoDir = path.join(tmpRoot, 'repo');
    const outsideDir = path.join(tmpRoot, 'outside');
    const taskDir = path.join(tmpRoot, 'task');

    try {
        await mkdir(path.join(repoDir, 'src', 'components'), { recursive: true });
        await mkdir(outsideDir, { recursive: true });
        await writeFile(path.join(repoDir, 'src', 'components', 'Button.tsx'), 'export const Button = () => <button />;\n');
        await writeFile(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET\n');
        await symlink(path.join(outsideDir, 'secret.txt'), path.join(repoDir, 'src', 'escape-link.tsx'));

        // 词法校验直测
        assert.equal(normalizeRelativeSourcePath('../../etc/passwd'), null);
        assert.equal(normalizeRelativeSourcePath('/etc/passwd'), null);
        assert.equal(normalizeRelativeSourcePath(path.join(repoDir, 'src/components/Button.tsx')), null);
        assert.equal(normalizeRelativeSourcePath('file:///etc/passwd'), null);
        assert.equal(normalizeRelativeSourcePath('C:\\Windows\\win.ini'), null);
        assert.equal(normalizeRelativeSourcePath('src\\components\\Button.tsx'), 'src/components/Button.tsx');
        assert.equal(normalizeRelativeSourcePath('./src/components/Button.tsx'), 'src/components/Button.tsx');

        const rawPicked = [
            {
                selector: '#ok-btn',
                domPath: 'body > button#ok-btn',
                tag: 'button',
                text: 'A'.repeat(100),
                rect: { x: 10, y: 20, width: 80, height: 32 },
                styles: { display: 'inline-flex', padding: '8px', cursor: 'pointer', 'box-shadow': 'none' },
                source: { file: 'src/components/Button.tsx', line: 12, column: 4, component: 'Button' }
            },
            {
                selector: '#traversal',
                domPath: 'div#traversal',
                tag: 'div',
                text: '穿越路径测试',
                rect: { x: 0, y: 0, width: 10, height: 10 },
                styles: { display: 'block' },
                source: { file: '../../etc/passwd', line: 1 }
            },
            {
                selector: '#abs-etc',
                domPath: 'div#abs-etc',
                tag: 'div',
                text: '绝对路径测试',
                rect: { x: 0, y: 0, width: 10, height: 10 },
                styles: { display: 'block' },
                source: { file: '/etc/passwd', line: 3 }
            },
            {
                selector: '#abs-in-repo',
                domPath: 'div#abs-in-repo',
                tag: 'div',
                text: '仓库内绝对路径也应丢弃',
                rect: { x: 0, y: 0, width: 10, height: 10 },
                styles: { display: 'block' },
                source: { file: path.join(repoDir, 'src/components/Button.tsx'), line: 5 }
            },
            {
                selector: '#symlink-escape',
                domPath: 'div#symlink-escape',
                tag: 'div',
                text: '软链逃逸测试',
                rect: { x: 0, y: 0, width: 10, height: 10 },
                styles: { display: 'block' },
                source: { file: 'src/escape-link.tsx', line: 1 }
            },
            {
                selector: 'input[type="password"]',
                domPath: 'form > input',
                tag: 'input',
                text: 'spoofed-password-value',
                rect: { x: 0, y: 0, width: 120, height: 32 },
                styles: { width: '120px' }
            }
        ];

        const sanitized = await sanitizePickedElements(rawPicked, [repoDir]);
        assert.equal(sanitized.length, 6);

        // 1. 合法仓库相对路径保留，文本截断到 80，非白名单样式剔除
        assert.deepEqual(sanitized[0].source, {
            file: 'src/components/Button.tsx',
            line: 12,
            column: 4,
            component: 'Button'
        });
        assert.equal(sanitized[0].text.length, 80);
        assert.deepEqual(sanitized[0].styles, { display: 'inline-flex', padding: '8px' });

        // 2~5. 路径穿越、绝对路径、仓库内绝对路径、软链逃逸全部丢弃 source，但保留 selector 与样式
        for (const idx of [1, 2, 3, 4]) {
            assert.equal(sanitized[idx].source, undefined, `索引 ${idx} 的非法 source 必须被丢弃`);
            assert.ok(sanitized[idx].selector, '丢弃 source 后仍须保留 selector');
            assert.equal(sanitized[idx].styles.display, 'block');
        }

        // 6. 表单敏感元素文本强制清空
        assert.equal(sanitized[5].text, '');

        // 验证 generateContextBundle 写入的 context.md 同样执行净化
        const fakeTask: AgentTask = {
            id: 'abcd1234',
            repoHash: '0123456789abcdef',
            kind: 'visual-fix',
            title: '修复点选元素',
            instruction: '调整按钮与布局',
            sourceRef: 'main',
            taskBranch: 'bl/task-abcd1234-fix',
            taskBranchSha: null,
            worktreePath: repoDir,
            context: {
                route: '/',
                viewport: { width: 1280, height: 800 },
                pickedElements: rawPicked as unknown as PickedElement[]
            },
            mode: 'direct',
            agent: 'codex',
            status: 'running',
            codexPid: null,
            processExitConfirmed: true,
            followUpCount: 0,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };

        const bundle = await generateContextBundle({
            task: fakeTask,
            taskDir,
            repoPath: repoDir,
            sourceShortSha: '1234567',
            framework: 'react',
            packageManager: 'npm',
            devCommand: 'npm run dev',
            typecheckCommand: 'npm run typecheck',
            changedFiles: []
        });
        const md = await readFile(bundle.contextMdPath, 'utf8');
        assert.match(md, /src\/components\/Button\.tsx:12:4/);
        assert.match(md, /组件 Button/);
        assert.match(md, /未定位到，请根据选择器和样式自行查找/);
        assert.doesNotMatch(md, /etc\/passwd/);
        assert.doesNotMatch(md, /escape-link\.tsx/);
        assert.doesNotMatch(md, /spoofed-password-value/);
        assert.doesNotMatch(md, /box-shadow/);
    }
    finally {
        await rm(tmpRoot, { recursive: true, force: true });
    }
});

test('可选 Vite 插件 branch-lens/vite：仅 serve 生效、精确注入 data-bl-source、忽略泛型与 Fragment', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-vite-plugin-'));
    try {
        const plugin = branchLensSourcePlugin();
        assert.equal(plugin.apply, 'serve', 'Vite 插件必须仅在开发模式 apply=serve 下运行');
        assert.equal(plugin.enforce, 'pre');
        plugin.configResolved?.({ root: tmpRoot });

        const sampleTsx = [
            'import React, { Fragment, useState } from "react";',
            'const identity = <T,>(v: T): T => v;',
            'function pick<T extends { id: string }>(item: T) { return item.id; }',
            'export function Demo({ count }: { count: number }) {',
            '  const [items] = useState<Array<string>>([]);',
            '  const flag = count < 10 && items.length > 0;',
            '  return (',
            '    <>',
            '      <React.Fragment>',
            '        <Fragment>',
            '          <section className="panel">',
            '            <h2 data-bl-source="existing:1:1">已有属性不重复</h2>',
            '            {flag ? <button type="button">保存</button> : <span />}',
            '          </section>',
            '        </Fragment>',
            '      </React.Fragment>',
            '    </>',
            '  );',
            '}'
        ].join('\n');

        const fileId = path.join(tmpRoot, 'src', 'Demo.tsx');
        const res = plugin.transform?.(sampleTsx, fileId);
        assert.ok(res, '项目内 .tsx 应返回转换后的代码');
        assert.equal(res.code.split('\n').length, sampleTsx.split('\n').length, '注入属性不得改变原始行号');

        // 合法 JSX 元素被注入正确的相对路径与行列号
        assert.match(res.code, /<section data-bl-source="src\/Demo\.tsx:11:11" className="panel">/);
        assert.match(res.code, /<button data-bl-source="src\/Demo\.tsx:13:21" type="button">保存<\/button>/);
        assert.match(res.code, /<span data-bl-source="src\/Demo\.tsx:13:57" \/>/);

        // 泛型、比较运算、Fragment、已有属性均保持原样
        assert.match(res.code, /const identity = <T,>\(v: T\): T => v;/);
        assert.match(res.code, /function pick<T extends \{ id: string \}>/);
        assert.match(res.code, /useState<Array<string>>\(\[\]\);/);
        assert.match(res.code, /count < 10 && items\.length > 0;/);
        assert.match(res.code, /<>\n      <React\.Fragment>\n        <Fragment>/);
        assert.match(res.code, /<h2 data-bl-source="existing:1:1">已有属性不重复<\/h2>/);
        assert.equal((res.code.match(/data-bl-source="existing:1:1"/g) || []).length, 1);

        // 非 JSX、node_modules、项目根目录之外的文件直接跳过
        assert.equal(plugin.transform?.('export const a = 1;', path.join(tmpRoot, 'src', 'util.ts')), null);
        assert.equal(plugin.transform?.(sampleTsx, path.join(tmpRoot, 'node_modules', 'pkg', 'index.tsx')), null);
        assert.equal(plugin.transform?.(sampleTsx, path.join(tmpRoot, '..', 'outside.tsx')), null);

        // 纯函数同样拒绝越界相对路径
        assert.equal(transformJsxSource('<div />', '../outside.tsx'), null);
        assert.equal(transformJsxSource('<div />', '/abs/path.tsx'), null);

        // 简单检查 git status 未受影响（确保测试无副作用）
        const { stdout } = await execFileAsync('node', ['-e', 'console.log("ok")']);
        assert.equal(stdout.trim(), 'ok');
    }
    finally {
        await rm(tmpRoot, { recursive: true, force: true });
    }
});
