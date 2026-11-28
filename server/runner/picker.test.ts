import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { transform as esbuildTransform } from 'esbuild';
import { createApp } from '../app.js';
import { buildBridgeScript } from './proxy.js';
import {
    PICKED_ELEMENT_STYLE_WHITELIST,
    PICKED_TEXT_MAX_LENGTH,
    normalizeRelativeSourcePath,
    parsePickedElements, resolvePickedSources
} from '../agent/pickedElement.js';
import { generateContextBundle } from '../agent/contextBundle.js';
import { branchLensSourcePlugin, transformJsxSource } from '../vite/index.js';
import type { AgentTask, PickedElement, PreviewInstance } from '../types.js';

interface JsdomInstance {
    window: Window & typeof globalThis & { eval: (code: string) => unknown };
}

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string, options: { url: string; runScripts: 'dangerously' }) => JsdomInstance;
};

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

async function snapshotProjectHashes(dir: string, prefix = ''): Promise<Record<string, string>> {
    const entries = await readdir(dir, { withFileTypes: true });
    const out: Record<string, string> = {};
    for (const entry of entries) {
        if (entry.name === '.git') continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            Object.assign(out, await snapshotProjectHashes(full, rel));
        }
        else {
            const buf = await readFile(full);
            out[rel] = createHash('sha256').update(buf).digest('hex');
        }
    }
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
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

        // 7. bl:navigate 跨源同源校验：拒绝 //evil.example 与 https://evil.example 跨源跳转
        const hrefBefore = win.location.href;
        dispatchFromParent({ __bl_cmd: true, type: 'bl:navigate', route: '//evil.example/hijack' });
        assert.equal(win.location.href, hrefBefore, '协议相对跨源 //evil.example 必须被 bl:navigate 拒绝');
        dispatchFromParent({ __bl_cmd: true, type: 'bl:navigate', route: 'https://evil.example/phish' });
        assert.equal(win.location.href, hrefBefore, '显式跨源 https://evil.example 必须被 bl:navigate 拒绝');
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

        assert.deepEqual(pickEl(hero).source, {
            file: 'src/pages/Hero.tsx',
            line: 18,
            column: 6,
            component: 'HeroBanner'
        });
        assert.deepEqual(pickEl(card).source, {
            file: 'src/components/FeatureCard.tsx',
            line: 27,
            column: 11,
            component: 'FeatureCard'
        });
        assert.equal(pickEl(broken).source, undefined);
        assert.equal(pickEl(plain).source, undefined);
    }
    finally {
        dom.window.close();
    }
});

test('注入脚本敏感字段保护与 80 字截断：跳过 input/textarea/select/option/optgroup/password 并截断超长文本', () => {
    const longText = '枝镜视觉对比测试文案'.repeat(15); // 150 字
    const { dom, win, posted, dispatchFromParent } = createBridgeDom(`<!doctype html>
      <html>
        <body>
          <input id="pwd-input" type="password" value="TopSecretPwd!999" />
          <input id="user-input" type="text" value="SensitiveApiKey-xyz" />
          <textarea id="bio-area">PrivateDraftSecret</textarea>
          <select id="multi-select" multiple>
            <optgroup id="secret-group" label="内部账号">
              <option id="secret-opt" value="sk-live-999">敏感选项</option>
            </optgroup>
          </select>
          <div id="form-wrap">
            登录表单
            <input type="password" value="NestedPassword!" />
            <textarea>NestedTextareaSecret</textarea>
            <select><option>NestedSecretOption</option></select>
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
        const secretOpt = win.document.getElementById('secret-opt')!;
        const secretGroup = win.document.getElementById('secret-group')!;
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
        assert.equal(pickEl(secretOpt).text, '', '直接点选 <select multiple> 内 <option> 时 text 必须为空');
        assert.equal(pickEl(secretGroup).text, '', '直接点选 <optgroup> 时 text 必须为空');

        const pickedWrap = pickEl(formWrap);
        assert.doesNotMatch(pickedWrap.text, /NestedPassword|NestedTextareaSecret|NestedSecretOption/);
        assert.match(pickedWrap.text, /登录表单/);
        assert.match(pickedWrap.text, /立即提交/);

        const pickedLong = pickEl(longPara);
        assert.equal(Array.from(pickedLong.text).length, PICKED_TEXT_MAX_LENGTH, '文本必须截断到 80 字');
    }
    finally {
        dom.window.close();
    }
});

test('后端 source 单一根校验、悬空软链拒绝、/api/repo/sanitize-picked-elements 与 context.md 生成', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-picker-sec-'));
    const prevHome = process.env.BRANCH_LENS_HOME;
    process.env.BRANCH_LENS_HOME = path.join(tmpRoot, 'home');

    const repoDir = path.join(tmpRoot, 'repo');
    const worktreeDir = path.join(tmpRoot, 'worktree');
    const outsideDir = path.join(tmpRoot, 'outside');
    const taskDir = path.join(tmpRoot, 'task');

    try {
        await mkdir(path.join(repoDir, 'src', 'components'), { recursive: true });
        await mkdir(path.join(worktreeDir, 'src', 'components'), { recursive: true });
        await mkdir(outsideDir, { recursive: true });

        execFileSync('git', ['-C', repoDir, 'init', '-b', 'main']);
        execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.com']);
        execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test']);

        await writeFile(path.join(repoDir, 'src', 'components', 'Button.tsx'), 'export const Button = () => <button />;\n');
        // 主仓库中 Trap.tsx 是普通文件，但在任务 worktree 中指向仓库外！
        await writeFile(path.join(repoDir, 'src', 'components', 'Trap.tsx'), 'export const Trap = () => <div />;\n');
        await writeFile(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET\n');

        execFileSync('git', ['-C', repoDir, 'add', '.']);
        execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init']);

        // 任务 worktree 中的文件布局
        await writeFile(path.join(worktreeDir, 'src', 'components', 'Button.tsx'), 'export const Button = () => <button />;\n');
        await symlink(path.join(outsideDir, 'secret.txt'), path.join(worktreeDir, 'src', 'components', 'Trap.tsx'));
        await symlink(path.join(outsideDir, 'secret.txt'), path.join(worktreeDir, 'src', 'components', 'BranchOnlyTrap.tsx'));
        // 悬空软链（指向不存在目标，必须直接拒绝，不做 readlink 词法兜底）
        await symlink(path.join(outsideDir, 'missing.txt'), path.join(worktreeDir, 'src', 'dangling-outside.tsx'));
        await symlink('./missing-local.tsx', path.join(worktreeDir, 'src', 'dangling-local.tsx'));
        await symlink(path.join(outsideDir, 'missing-dir'), path.join(worktreeDir, 'src', 'dangling-dir'));

        // 词法校验直测
        assert.equal(normalizeRelativeSourcePath('../../etc/passwd'), null);
        assert.equal(normalizeRelativeSourcePath('/etc/passwd'), null);
        assert.equal(normalizeRelativeSourcePath(path.join(repoDir, 'src/components/Button.tsx')), null);
        assert.equal(normalizeRelativeSourcePath('file:///etc/passwd'), null);
        assert.equal(normalizeRelativeSourcePath('C:\\Windows\\win.ini'), null);
        assert.equal(normalizeRelativeSourcePath('src\\components\\Button.tsx'), 'src/components/Button.tsx');

        const rawPicked = [
            {
                route: '/products?tab=new',
                selector: '#ok-btn',
                domPath: 'body > button#ok-btn',
                tag: 'button',
                text: 'A'.repeat(100),
                rect: { x: 10, y: 20, width: 80, height: 32 },
                styles: { display: 'inline-flex', padding: '8px', cursor: 'pointer', 'box-shadow': 'none' },
                source: { file: 'src/components/Button.tsx', line: 12, column: 4, component: 'Button' }
            },
            {
                selector: '#wt-trap-normal-in-main',
                domPath: 'div#wt-trap-normal-in-main',
                tag: 'div',
                text: '主仓普通文件但worktree是越界软链',
                rect: { x: 0, y: 0, width: 10, height: 10 },
                styles: { display: 'block' },
                source: { file: 'src/components/Trap.tsx', line: 5 }
            },
            {
                selector: '#wt-trap-missing-in-main',
                domPath: 'div#wt-trap-missing-in-main',
                tag: 'div',
                text: '主仓不存在但worktree是越界软链',
                rect: { x: 0, y: 0, width: 10, height: 10 },
                styles: { display: 'block' },
                source: { file: 'src/components/BranchOnlyTrap.tsx', line: 7 }
            },
            {
                selector: '#dangling-out',
                domPath: 'div#dangling-out',
                tag: 'div',
                text: '悬空外部软链',
                rect: { x: 0, y: 0, width: 10, height: 10 },
                styles: { display: 'block' },
                source: { file: 'src/dangling-outside.tsx', line: 1 }
            },
            {
                selector: '#dangling-local',
                domPath: 'div#dangling-local',
                tag: 'div',
                text: '悬空本地软链',
                rect: { x: 0, y: 0, width: 10, height: 10 },
                styles: { display: 'block' },
                source: { file: 'src/dangling-local.tsx', line: 1 }
            },
            {
                selector: '#dangling-dir-sub',
                domPath: 'div#dangling-dir-sub',
                tag: 'div',
                text: '悬空目录软链+后缀',
                rect: { x: 0, y: 0, width: 10, height: 10 },
                styles: { display: 'block' },
                source: { file: 'src/dangling-dir/sub.tsx', line: 1 }
            },
            {
                selector: '#traversal',
                domPath: 'div#traversal',
                tag: 'div',
                text: '穿越路径',
                rect: { x: 0, y: 0, width: 10, height: 10 },
                styles: { display: 'block' },
                source: { file: '../../etc/passwd', line: 1 }
            },
            {
                selector: 'option#secret-opt',
                domPath: 'select > option#secret-opt',
                tag: 'option',
                text: 'spoofed-option-value',
                rect: { x: 0, y: 0, width: 120, height: 24 },
                styles: { width: '120px' }
            }
        ];

        // 1. 直接按 worktree 单一根净化
        const sanitized = await resolvePickedSources(parsePickedElements(rawPicked), worktreeDir);
        assert.equal(sanitized.length, 8);
        assert.deepEqual(sanitized[0].source, {
            file: 'src/components/Button.tsx',
            line: 12,
            column: 4,
            component: 'Button'
        });
        assert.equal(sanitized[0].route, '/products?tab=new');
        assert.equal(sanitized[0].text.length, 80);
        assert.deepEqual(sanitized[0].styles, { display: 'inline-flex', padding: '8px' });
        for (const idx of [1, 2, 3, 4, 5, 6]) {
            assert.equal(sanitized[idx].source, undefined, `索引 ${idx} 的软链/悬空软链/穿越路径必须丢弃 source`);
            assert.ok(sanitized[idx].selector, '丢弃 source 后必须保留 selector');
        }
        assert.equal(sanitized[7].text, '', '后端净化同样清空 option 敏感文本');

        // 2. generateContextBundle 同时存在 worktreePath 与 repoPath 时，必须仅按 worktreePath 单一根校验
        const fakeTask: AgentTask = {
            id: 'abcd1234',
            repoHash: '0123456789abcdef',
            kind: 'visual-fix',
            title: '修复点选元素',
            instruction: '调整按钮与布局',
            sourceRef: 'main',
            taskBranch: 'bl/task-abcd1234-fix',
            taskBranchSha: null,
            worktreePath: worktreeDir,
            context: {
                route: '/',
                viewport: { width: 1280, height: 800 },
                pickedElements: parsePickedElements(rawPicked)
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
            framework: 'vite',
            packageManager: 'npm',
            devCommand: 'npm run dev',
            typecheckCommand: 'npm run typecheck',
            changedFiles: []
        });
        const md = await readFile(bundle.contextMdPath, 'utf8');
        assert.match(md, /src\/components\/Button\.tsx:12:4/);
        assert.deepEqual(md.match(/- 所在路由：.*/g), ['- 所在路由：`/products?tab=new`']);
        assert.match(md, /未定位到，请根据选择器和样式自行查找/);
        assert.doesNotMatch(md, /Trap\.tsx/, 'worktree 中的越界软链绝不能被主仓同名普通文件掩盖放行');
        assert.doesNotMatch(md, /BranchOnlyTrap\.tsx/, 'worktree 中的越界软链绝不能被主仓 ENOENT 掩盖放行');
        assert.doesNotMatch(md, /src\/dangling-/);
        assert.doesNotMatch(md, /etc\/passwd/);
        assert.doesNotMatch(md, /spoofed-option-value/);
        assert.doesNotMatch(md, /box-shadow/);
        assert.equal(bundle.pickedElements[1].source, undefined);

        // 3. 验证 POST /api/repo/sanitize-picked-elements 严格绑定预览实例身份，实例缺失/不匹配绝不回退主仓
        const { app, store, pool } = createApp({ serverPort: 4950 });
        try {
            await store.select(repoDir);
            const mockInst: PreviewInstance = {
                id: 'inst-feat',
                ref: 'feat-ui',
                sha: '1111111',
                label: 'feat-ui',
                status: 'ready',
                statusMessage: '就绪',
                upstreamPort: 4410,
                proxyPort: 4411,
                previewUrl: 'http://127.0.0.1:4411',
                worktreePath: worktreeDir,
                startedAt: 1,
                lastUsedAt: 1,
                logs: []
            };
            pool.instances.set('feat-ui', mockInst);

            // (a) 实例 ID 匹配：按 feat-ui 预览 worktree 校验（Button 放行、worktree 软链 Trap.tsx 拦截）
            const res = await app.request('/api/repo/sanitize-picked-elements', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    ref: 'feat-ui',
                    instanceId: 'inst-feat',
                    elements: [rawPicked[0], rawPicked[1]]
                })
            });
            assert.equal(res.status, 200);
            const payload = (await res.json()) as { elements: PickedElement[] };
            assert.equal(payload.elements.length, 2);
            assert.equal(payload.elements[0].source?.file, 'src/components/Button.tsx');
            assert.equal(payload.elements[1].source, undefined, '应按 feat-ui 预览 worktree 拦截软链 Trap.tsx');

            // (b) 实例 ID 不匹配（旧实例已被替换）：绝不回退主仓库，直接剥离 source、保留 selector
            const staleRes = await app.request('/api/repo/sanitize-picked-elements', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    ref: 'feat-ui',
                    instanceId: 'stale-inst-id',
                    elements: [rawPicked[0]]
                })
            });
            assert.equal(staleRes.status, 200);
            const stalePayload = (await staleRes.json()) as { elements: PickedElement[] };
            assert.equal(stalePayload.elements[0].selector, '#ok-btn');
            assert.equal(stalePayload.elements[0].source, undefined, 'instanceId 不匹配时绝不能回退 repoPath');

            // (c) 目标分支无已就绪预览实例：同样不回退主仓库，剥离 source 保留 selector
            const missingInstRes = await app.request('/api/repo/sanitize-picked-elements', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    ref: 'stopped-branch',
                    elements: [rawPicked[1]]
                })
            });
            assert.equal(missingInstRes.status, 200);
            const missingPayload = (await missingInstRes.json()) as { elements: PickedElement[] };
            assert.equal(missingPayload.elements[0].selector, '#wt-trap-normal-in-main');
            assert.equal(missingPayload.elements[0].source, undefined, '无预览实例时绝不能回退主仓放行同名普通文件');

            // (d) ref === '__working__'：固定按主仓库 repoDir 校验（主仓内 Button.tsx 放行）
            const workingRes = await app.request('/api/repo/sanitize-picked-elements', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    ref: '__working__',
                    elements: [rawPicked[0]]
                })
            });
            assert.equal(workingRes.status, 200);
            const workingPayload = (await workingRes.json()) as { elements: PickedElement[] };
            assert.equal(workingPayload.elements[0].source?.file, 'src/components/Button.tsx');
        }
        finally {
            await pool.dispose();
        }
    }
    finally {
        if (prevHome === undefined) delete process.env.BRANCH_LENS_HOME;
        else process.env.BRANCH_LENS_HOME = prevHome;
        await rm(tmpRoot, { recursive: true, force: true });
    }
});

test('可选 Vite 插件 branch-lens/vite（TS AST）：覆盖正则/位运算/紧邻展开属性/块注释/嵌套 JSX/三换行 + esbuild 编译与全量哈希快照', async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-vite-plugin-'));
    const prevHome = process.env.BRANCH_LENS_HOME;
    process.env.BRANCH_LENS_HOME = path.join(tmpRoot, 'home');
    const projectDir = path.join(tmpRoot, 'user-project');

    try {
        await mkdir(path.join(projectDir, 'src'), { recursive: true });
        execFileSync('git', ['-C', projectDir, 'init', '-b', 'main']);
        execFileSync('git', ['-C', projectDir, 'config', 'user.email', 'test@example.com']);
        execFileSync('git', ['-C', projectDir, 'config', 'user.name', 'Test']);

        const viteConfigContent = `import { defineConfig } from 'vite';\nexport default defineConfig({ plugins: [] });\n`;
        const viteConfigPath = path.join(projectDir, 'vite.config.ts');
        await writeFile(viteConfigPath, viteConfigContent);
        await writeFile(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'user-proj', private: true }));

        const sampleTsx = [
            'import React, { Fragment, useState } from "react";',
            'export const re = /<button>/;',
            'export const charClassRe = /[<div/>]/g;',
            'export function checkRegex(ok: boolean, text: string) { if (ok) /<button>/.test(text); return (1 << 2) > 0; }',
            'export function shiftCompare(a: number, b: number, c: number) { return a<<b>c; }',
            'const identity = <T,>(v: T): T => v;',
            'function pick<T extends { id: string }>(item: T) { return item.id; }',
            'const Badge = () => <span>NEW</span>;',
            'function Select<T>({ value }: { value: T }) { return <div>{String(value)}</div>; }',
            'const Card = ({ extra, footer, children }: { extra?: React.ReactNode; footer?: React.ReactNode; children?: React.ReactNode }) => <div>{extra}{children}{footer}</div>;',
            'export function Demo({ a, b, count, props }: { a: number; b: number; count: number; props: Record<string, unknown> }) {',
            '  const ratio = a / b;',
            '  const [items] = useState<Array<string>>([]);',
            '  const flag = count < 10 && ratio > 0 && items.length >= 0;',
            '  return (',
            '    <>',
            '      <React.Fragment>',
            '        <Fragment>',
            '          <Card extra={<Badge />} footer={flag ? <button{...props}>保存</button> : <em />}>',
            '            <button /* comment */ className="x" />',
            '            <Select<Array<string> /* > */> value={items} />',
            '            <p>Don\'t divide 1 / 2 <b>now</b></p>',
            '            <h2 data-bl-source="existing:1:1">已有属性不重复</h2>',
            '          </Card>',
            '        </Fragment>',
            '      </React.Fragment>',
            '    </>',
            '  );',
            '}'
        ].join('\n');

        const demoPath = path.join(projectDir, 'src', 'Demo.tsx');
        await writeFile(demoPath, sampleTsx);
        execFileSync('git', ['-C', projectDir, 'add', '.']);
        execFileSync('git', ['-C', projectDir, 'commit', '-m', 'init']);

        // 拍摄用户项目内全部非 .git 文件的 SHA-256 哈希快照
        const hashesBefore = await snapshotProjectHashes(projectDir);

        const plugin = branchLensSourcePlugin();
        assert.equal(plugin.apply, 'serve', 'Vite 插件必须仅在开发模式 apply=serve 下运行');
        assert.equal(plugin.enforce, 'pre');
        plugin.configResolved?.({ root: projectDir });

        const res = plugin.transform?.(sampleTsx, demoPath);
        assert.ok(res, '项目内 .tsx 应返回转换后的代码');
        assert.equal(res.code.split('\n').length, sampleTsx.split('\n').length, '注入属性不得改变原始行号');

        // 1. 正则字面量（含 if (ok) /<button>/.test(text)）、位运算比较 a<<b>c、除法原样保留
        assert.match(res.code, /export const re = \/<button>\/;/);
        assert.match(res.code, /export const charClassRe = \/\[<div\/>\]\/g;/);
        assert.match(res.code, /if \(ok\) \/<button>\/\.test\(text\);/);
        assert.match(res.code, /return a<<b>c;/);
        assert.match(res.code, /const ratio = a \/ b;/);

        // 2. 属性内嵌套 JSX、<button{...props}>、属性间块注释、嵌套泛型组件 <Select<Array<string>>> 均精确注入
        assert.match(res.code, /<Card data-bl-source="src\/Demo\.tsx:19:11"/);
        assert.match(res.code, /extra=\{<Badge data-bl-source="src\/Demo\.tsx:19:24" \/>\}/);
        assert.match(res.code, /<button data-bl-source="src\/Demo\.tsx:19:50" \{\.\.\.props\}>保存<\/button>/);
        assert.match(res.code, /<button data-bl-source="src\/Demo\.tsx:20:13" \/\* comment \*\/ className="x" \/>/);
        assert.match(res.code, /<Select<Array<string> \/\* > \*\/> data-bl-source="src\/Demo\.tsx:21:13" value=\{items\} \/>/);
        assert.match(res.code, /<p data-bl-source="src\/Demo\.tsx:22:13">Don't divide 1 \/ 2 <b data-bl-source="src\/Demo\.tsx:22:35">now<\/b><\/p>/);
        assert.match(res.code, /<h2 data-bl-source="existing:1:1">已有属性不重复<\/h2>/);
        assert.equal((res.code.match(/data-bl-source="existing:1:1"/g) || []).length, 1);

        // 3. 泛型与 Fragment 原样保留
        assert.match(res.code, /const identity = <T,>\(v: T\): T => v;/);
        assert.match(res.code, /function pick<T extends \{ id: string \}>/);
        assert.match(res.code, /useState<Array<string>>\(\[\]\);/);
        assert.match(res.code, /<>\n      <React\.Fragment>\n        <Fragment>/);

        // 4. 用真实 esbuild 编译转换后的 TSX，断言零语法错误且零警告
        const compiled = await esbuildTransform(res.code, {
            loader: 'tsx',
            jsx: 'automatic',
            sourcefile: 'src/Demo.tsx'
        });
        assert.equal(compiled.warnings.length, 0);
        assert.match(compiled.code, /"data-bl-source": "src\/Demo\.tsx:19:24"/);
        assert.match(compiled.code, /"data-bl-source": "src\/Demo\.tsx:19:50"/);
        assert.match(compiled.code, /"data-bl-source": "src\/Demo\.tsx:20:13"/);
        assert.match(compiled.code, /"data-bl-source": "src\/Demo\.tsx:21:13"/);

        // 5. 单独 \r 与 \r\n 换行符行号精度验证 + esbuild 编译验证
        const crCode = 'if (ok) /<button>/.test(s);\rconst x = a<<b>c;\rexport const El = () => <div />;';
        const crOut = transformJsxSource(crCode, 'src/Cr.tsx');
        assert.ok(crOut);
        assert.match(crOut.code, /if \(ok\) \/<button>\/\.test\(s\);/);
        assert.match(crOut.code, /const x = a<<b>c;/);
        assert.match(crOut.code, /<div data-bl-source="src\/Cr\.tsx:3:25" \/>/);
        await esbuildTransform(crOut.code, { loader: 'tsx', jsx: 'automatic' });

        const crlfCode = 'const r = /[<a\/>]/;\r\nconst y = 1 / 2;\r\nexport const El2 = () => <Card extra={<Badge />} />;';
        const crlfOut = transformJsxSource(crlfCode, 'src/Crlf.tsx');
        assert.ok(crlfOut);
        assert.match(crlfOut.code, /<Card data-bl-source="src\/Crlf\.tsx:3:26"/);
        assert.match(crlfOut.code, /<Badge data-bl-source="src\/Crlf\.tsx:3:39" \/>/);
        await esbuildTransform(crlfOut.code, { loader: 'tsx', jsx: 'automatic' });

        // 6. 非 JSX、node_modules、越界路径全部跳过
        assert.equal(plugin.transform?.('export const a = 1;', path.join(projectDir, 'src', 'util.ts')), null);
        assert.equal(plugin.transform?.(sampleTsx, path.join(projectDir, 'node_modules', 'pkg', 'index.tsx')), null);
        assert.equal(plugin.transform?.(sampleTsx, path.join(projectDir, '..', 'outside.tsx')), null);
        assert.equal(transformJsxSource('<div />', '../outside.tsx'), null);
        assert.equal(transformJsxSource('<div />', '/abs/path.tsx'), null);

        // 7. 真实主服务接入用户项目后，全量对比所有非 .git 文件的 SHA-256 哈希快照，确认零改动
        const { app, store, pool } = createApp({ serverPort: 4950 });
        try {
            await store.select(projectDir);
            const treeRes = await app.request('/api/repo/tree');
            assert.equal(treeRes.status, 200);
        }
        finally {
            await pool.dispose();
        }

        const hashesAfter = await snapshotProjectHashes(projectDir);
        assert.deepEqual(hashesAfter, hashesBefore, 'BranchLens 绝不能改动用户项目内任何非 .git 文件');
    }
    finally {
        if (prevHome === undefined) delete process.env.BRANCH_LENS_HOME;
        else process.env.BRANCH_LENS_HOME = prevHome;
        await rm(tmpRoot, { recursive: true, force: true });
    }
});
