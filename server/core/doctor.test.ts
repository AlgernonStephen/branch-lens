import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createAppContext } from '../context.js';
import { testEnv } from '../test/reportFixture.js';
import { APP_VERSION } from '../version.js';
import { buildDoctorReport, type DoctorProbes } from './doctor.js';
import { Hono } from 'hono';
import { register as registerDoctor } from '../http/routes/doctor.js';

async function fixture(t: TestContext, installed = true) {
    const home = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-doctor-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    testEnv(t, 'BRANCH_LENS_HOME', home);
    return createAppContext({
        serverPort: 4950, cwd: home,
        codexAdapter: {
            id: 'codex',
            detect: async () => ({ installed, version: installed ? 'codex 1.0' : undefined }),
            cancel: async () => false,
            run: async () => { throw new Error('环境自检不应执行 Codex 任务'); }
        }
    });
}

test('环境自检报告不存在、不可执行或指向目录的自定义 Chrome 路径', async t => {
    const ctx = await fixture(t);
    const file = path.join(ctx.cwd, 'chromium');
    testEnv(t, 'BRANCH_LENS_CHROME_PATH', file);
    const probes: DoctorProbes = { commandVersion: async () => null };
    const check = async () => (await buildDoctorReport(ctx, probes)).checks.find(item => item.id === 'chrome')!;
    assert.equal((await check()).status, 'warn');
    assert.ok((await check()).detail.startsWith(`环境变量 BRANCH_LENS_CHROME_PATH 指向的路径无效：${file}`));
    process.env.BRANCH_LENS_CHROME_PATH = ctx.cwd;
    assert.equal((await check()).status, 'warn');

    if (process.platform !== 'win32') {
        process.env.BRANCH_LENS_CHROME_PATH = file;
        await writeFile(file, '', { mode: 0o600 });
        assert.equal((await check()).status, 'warn');
        await chmod(file, 0o700);
        assert.deepEqual(await check(), { id: 'chrome', status: 'ok', detail: `已找到浏览器，路径为 ${file}` });
    }
});

test('环境自检报告七项正常检查，并采用当前仓库的包管理器', async t => {
    const ctx = await fixture(t);
    const selected = path.join(ctx.cwd, 'selected');
    await mkdir(selected);
    await writeFile(path.join(selected, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0');
    await ctx.store.select(selected);
    await ctx.store.update({ ai: { provider: 'codex-agent' } });
    const discovered: string[] = [];
    const report = await buildDoctorReport(ctx, {
        platform: 'linux', nodeVersion: '20.0.0', chrome: async () => '/usr/bin/chromium',
        gitRoot: async cwd => cwd,
        gitHasCommits: async () => true,
        commandVersion: async command => {
            discovered.push(command);
            return command === 'git' ? 'git version 2.50.0' : '10.1.0';
        }
    });
    assert.deepEqual(discovered, ['git', 'pnpm']);
    assert.equal(report.platform, 'linux');
    assert.equal(report.version, APP_VERSION);
    assert.equal(report.cwdRepoPath, ctx.cwd);
    assert.equal(report.cwdIsGitRepo, true);
    assert.equal(report.cwdHasGitCommits, true);
    assert.equal(report.activeRepoPath, selected);
    assert.deepEqual(report.checks.map(check => check.id), ['node', 'git', 'packageManager', 'chrome', 'codex', 'ai', 'repo']);
    assert.ok(report.checks.every(check => check.status === 'ok'));
    assert.match(report.checks[2].detail, /pnpm 10\.1\.0/);
    assert.equal(report.checks.find(check => check.id === 'repo')?.detail, `当前仓库为 ${selected}`);
});

test('环境自检区分已有提交和刚初始化的启动仓库', async t => {
    const ctx = await fixture(t);
    const root = ctx.cwd;
    const cwd = path.join(root, 'src');
    await mkdir(cwd);
    const probes: DoctorProbes = {
        chrome: async () => null,
        commandVersion: async () => 'version',
        gitRoot: async dir => dir === cwd ? root : null
    };
    const doctor = async (hasCommits: boolean) => {
        const report = await buildDoctorReport({ ...ctx, cwd }, {
            ...probes,
            gitHasCommits: async gitRoot => {
                assert.equal(gitRoot, root);
                return hasCommits;
            }
        });
        assert.equal(report.cwdIsGitRepo, true);
        assert.equal(report.cwdHasGitCommits, hasCommits);
        return report.checks.find(check => check.id === 'repo')!;
    };

    assert.deepEqual(await doctor(true), {
        id: 'repo', status: 'ok', detail: `启动目录位于 Git 仓库 ${root}`
    });
    const empty = await doctor(false);
    assert.equal(empty.status, 'warn');
    assert.match(empty.detail, /刚初始化 Git.*还没有第一条提交.*git add \. && git commit -m "init".*读取分支/);
    assert.equal(empty.fixCommand, 'git add . && git commit -m "init"');

    await ctx.store.select(path.join(root, '失效的仓库'));
    const withCommits = await doctor(true);
    assert.equal(withCommits.status, 'warn');
    assert.ok(withCommits.detail.includes(`可选用 ${root}`));
    const withoutCommits = await doctor(false);
    assert.equal(withoutCommits.status, 'warn');
    assert.match(withoutCommits.detail, /启动目录.*尚无提交/);
    assert.doesNotMatch(withoutCommits.detail, /可选用/);
});

test('隔离可选能力缺失并提示 Node、包管理器和仓库的修复方法', async t => {
    const ctx = await fixture(t, false);
    await ctx.store.update({ ai: { provider: 'none', apiKey: '' } });
    const probes: DoctorProbes = {
        platform: 'darwin', nodeVersion: '18.19.0', chrome: async () => null,
        gitRoot: async () => null,
        gitHasCommits: async () => assert.fail('启动目录不是 Git 仓库，无需探测提交'),
        commandVersion: async cmd => cmd === 'git' ? 'git version 2.50.0' : null
    };
    const report = await buildDoctorReport(ctx, probes);
    const checks = Object.fromEntries(report.checks.map(check => [check.id, check]));
    assert.equal(report.cwdIsGitRepo, false);
    assert.equal(report.cwdHasGitCommits, false);
    assert.equal(report.cwdRepoPath, null);
    assert.equal(report.activeRepoPath, null);
    assert.equal(checks.node.status, 'missing');
    assert.match(checks.node.detail, /Node\.js 20/);
    assert.equal(checks.packageManager.status, 'missing');
    assert.match(checks.packageManager.detail, /npm/);
    assert.equal(checks.chrome.status, 'warn');
    assert.match(checks.chrome.detail, /代码差异、AI 总结、开发历程和双预览仍可使用/);
    assert.equal(checks.chrome.fixCommand, 'brew install --cask google-chrome');
    assert.equal(checks.codex.status, 'warn');
    assert.equal(checks.codex.fixCommand, 'npm i -g @openai/codex');
    assert.equal(checks.ai.status, 'warn');
    assert.match(checks.ai.detail, /API Key/);
    assert.equal(checks.repo.status, 'warn');
    assert.match(checks.repo.detail, /选择 Git 仓库/);

    await ctx.store.update({ ai: { provider: 'openai', apiKey: 'doctor-test-key' } });
    const configured = await buildDoctorReport(ctx, { ...probes, commandVersion: async () => null });
    assert.equal(configured.checks.find(check => check.id === 'git')?.status, 'missing');
    assert.equal(configured.checks.find(check => check.id === 'ai')?.status, 'ok');
    assert.doesNotMatch(JSON.stringify(configured), /doctor-test-key/);
});

test('包管理器仅探查锁文件，且在 Chrome、Codex 和提交探针完成前启动', async t => {
    const ctx = await fixture(t);
    const file = path.join(ctx.cwd, 'pnpm-lock.yaml');
    await writeFile(file, 'lockfileVersion: 9.0');
    const access = t.mock.method(fs, 'access');
    const read = t.mock.method(fs, 'readFile');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let managerStarted!: () => void;
    const manager = new Promise<void>(resolve => { managerStarted = resolve; });
    const started: string[] = [];
    t.mock.method(ctx.codexAdapter, 'detect', async () => {
        started.push('codex'); await gate; return { installed: false };
    });
    const report = buildDoctorReport(ctx, {
        gitRoot: async cwd => cwd,
        gitHasCommits: async () => { started.push('commits'); await gate; return true; },
        chrome: async () => { started.push('chrome'); await gate; return null; },
        commandVersion: async command => {
            started.push(command);
            if (command === 'pnpm') managerStarted();
            return '1.0';
        }
    });
    try {
        await Promise.race([manager, report.then(() => assert.fail('包管理器探针未执行'))]);
        assert.deepEqual(started, ['git', 'chrome', 'codex', 'commits', 'pnpm']);
        assert.ok(access.mock.calls.some(call => call.arguments[0] === file));
        assert.ok(!read.mock.calls.some(call => call.arguments[0] === file));
    } finally { release(); }
    assert.equal((await report).cwdHasGitCommits, true);
});

test('环境自检缓存 60 秒，刷新、自定义探针、配置和 Chrome 权限能即时触发重探', async t => {
    const ctx = await fixture(t);
    const detect = t.mock.method(ctx.codexAdapter, 'detect');
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const chrome = path.join(ctx.cwd, 'chrome');
    testEnv(t, 'BRANCH_LENS_CHROME_PATH', chrome);
    const app = new Hono();
    registerDoctor(app, ctx);
    const get = async (query = '') => {
        const res = await app.request('/api/doctor' + query);
        assert.equal(res.status, 200);
        return await res.json() as Awaited<ReturnType<typeof buildDoctorReport>>;
    };
    const initial = await get();
    assert.equal(detect.mock.callCount(), 1);
    now += 59_999;
    assert.deepEqual(await get(), initial);
    assert.equal(detect.mock.callCount(), 1);
    now++;
    await get();
    assert.equal(detect.mock.callCount(), 2);
    await get('?refresh=1');
    assert.equal(detect.mock.callCount(), 3);
    const custom = await buildDoctorReport(ctx, { chrome: async () => '/test/chromium', commandVersion: async () => null });
    assert.match(custom.checks.find(check => check.id === 'chrome')!.detail, /\/test\/chromium/);
    assert.equal(detect.mock.callCount(), 4);
    await ctx.store.update({ ai: { provider: 'openai', apiKey: 'doctor-test' } });
    assert.equal((await get()).checks.find(check => check.id === 'ai')?.status, 'ok');
    assert.equal(detect.mock.callCount(), 5);
    process.env.BRANCH_LENS_CHROME_PATH = chrome + '-changed';
    assert.match((await get()).checks.find(check => check.id === 'chrome')!.detail, /chrome-changed/);
    assert.equal(detect.mock.callCount(), 6);
    if (process.platform !== 'win32') {
        process.env.BRANCH_LENS_CHROME_PATH = chrome;
        await writeFile(chrome, '', { mode: 0o600 });
        assert.equal((await get()).checks.find(check => check.id === 'chrome')?.status, 'warn');
        await chmod(chrome, 0o700);
        assert.equal((await get()).checks.find(check => check.id === 'chrome')?.status, 'ok');
    }
});
