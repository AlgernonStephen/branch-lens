import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createAppContext } from '../context.js';
import { testEnv } from '../test/reportFixture.js';
import { APP_VERSION } from '../version.js';
import { buildDoctorReport, type DoctorProbes } from './doctor.js';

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
    assert.equal(report.activeRepoPath, selected);
    assert.deepEqual(report.checks.map(check => check.id), ['node', 'git', 'packageManager', 'chrome', 'codex', 'ai', 'repo']);
    assert.ok(report.checks.every(check => check.status === 'ok'));
    assert.match(report.checks[2].detail, /pnpm 10\.1\.0/);
});

test('隔离可选能力缺失并提示 Node、包管理器和仓库的修复方法', async t => {
    const ctx = await fixture(t, false);
    await ctx.store.update({ ai: { provider: 'none', apiKey: '' } });
    const probes: DoctorProbes = {
        platform: 'darwin', nodeVersion: '18.19.0', chrome: async () => null,
        gitRoot: async () => null, commandVersion: async cmd => cmd === 'git' ? 'git version 2.50.0' : null
    };
    const report = await buildDoctorReport(ctx, probes);
    const checks = Object.fromEntries(report.checks.map(check => [check.id, check]));
    assert.equal(report.cwdIsGitRepo, false);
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
