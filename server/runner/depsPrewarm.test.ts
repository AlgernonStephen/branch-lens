import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../app.js';
import { withRepoLock } from '../core/repoLock.js';
import { repoHash } from '../git/tree.js';
import { cleanOrphanWorktrees, prepareWorktree, prewarmWorktreePath, worktreeSlotPath } from '../git/worktree.js';
import { ConfigStore } from '../store/configStore.js';
import { deferred } from '../test/deferred.js';
import { reportFixture, testEnv } from '../test/reportFixture.js';
import type { DepsPrewarmStatus } from '../types.js';
import { buildPackageManagerInstallArgs, copyDepsDir, hasInstalledDeps, installDeps, readPackageManagerLock } from './deps.js';
import { depsCachePath, inspectDepsCache, listCachedDeps, saveDepsSnapshot, useCachedDeps } from './depsCache.js';
import { emptyDepsPrewarmStatus, InstancePool, type PoolDepsOptions } from './pool.js';

async function waitFor<T>(probe: () => T | Promise<T>, description: string): Promise<NonNullable<T>> {
    const until = Date.now() + 7000;
    while (Date.now() < until) {
        const result = await probe();
        if (result) return result;
        await delay(10);
    }
    assert.fail(description);
}

async function fixture(t: TestContext, branches: Record<string, string> = {}) {
    const f = await reportFixture(t);
    testEnv(t, 'BRANCH_LENS_DISABLE_PREWARM', undefined);
    testEnv(t, 'BRANCH_LENS_CODEX_HOME', path.join(f.dir, 'codex'));
    testEnv(t, 'BRANCH_LENS_DSH_HOME', path.join(f.dir, 'dsh'));
    await f.run('branch', 'no-package');
    await f.write('.gitignore', 'node_modules/\n.branch-lens-lockhash\n');
    await f.write('package.json', JSON.stringify({ scripts: { dev: 'node dev.mjs' } }));
    await f.write('package-lock.json', 'main');
    const main = await f.commit('主分支依赖');
    const shas = new Map([['main', main]]);
    const hashes = new Map([['main', (await readPackageManagerLock(f.repo)).hash]]);
    for (const [branch, lock] of Object.entries(branches)) {
        await f.run('switch', '-qc', branch, 'main');
        await f.write('package-lock.json', lock);
        if (lock === 'main') await f.write('same-lock.txt', branch);
        shas.set(branch, await f.commit(branch));
        hashes.set(branch, (await readPackageManagerLock(f.repo)).hash);
    }
    await f.run('switch', '-q', 'main');
    return { ...f, main, shas, hashes };
}

async function makeModules(cwd: string, value: string) {
    const modules = path.join(cwd, 'node_modules');
    await fs.mkdir(modules, { recursive: true });
    await fs.writeFile(path.join(modules, 'fixture'), value);
    return modules;
}

async function completeInstall(repo: string, cwd: string, opts: Parameters<typeof saveDepsSnapshot>[4] = {}) {
    const lock = await readPackageManagerLock(cwd);
    const modules = await makeModules(cwd, lock.hash);
    await fs.writeFile(path.join(cwd, '.branch-lens-lockhash'), lock.hash);
    await saveDepsSnapshot(repo, lock, modules, copyDepsDir, opts);
}

async function fakeNpm(t: TestContext, dir: string) {
    const bin = path.join(dir, 'bin');
    await fs.mkdir(bin);
    const invocations = path.join(dir, 'npm.jsonl');
    testEnv(t, 'PATH', bin + path.delimiter + process.env.PATH);
    await fs.writeFile(path.join(bin, 'nice'), '#!/bin/sh\n[ "$1:$2" = "-n:10" ] || exit 1\nshift 2\nexec "$@"\n', { mode: 0o755 });
    await fs.writeFile(path.join(bin, 'npm'), `#!/usr/bin/env node
const fs = require('node:fs');
const seed = fs.existsSync('node_modules/fixture') ? fs.readFileSync('node_modules/fixture', 'utf8') : null;
fs.appendFileSync(${JSON.stringify(invocations)}, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2), seed }) + '\\n');
fs.mkdirSync('node_modules', { recursive: true });
fs.writeFileSync('node_modules/fixture', fs.readFileSync('package-lock.json'));
`, { mode: 0o755 });
    return async () => (await fs.readFile(invocations, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
    })).split('\n').filter(Boolean).map(line => JSON.parse(line) as { cwd: string; argv: string[]; seed: string | null });
}

test('精确复用依次命中主仓、快照、同仓工作树和注入工作树，全程免安装', async t => {
    const f = await fixture(t, { b: 'b', c: 'c' });
    const npmCalls = await fakeNpm(t, f.dir);
    const mainModules = await makeModules(f.repo, '主仓');
    const clones: string[] = [];
    const phases: string[] = [];
    const opts = {
        cloneDirFn: async (source: string, dest: string) => { clones.push(source); await copyDepsDir(source, dest); },
        onPhase: (phase: string, message: string) => phases.push(`${phase}:${message}`)
    };
    const main = await prepareWorktree(f.repo, 'slot-0', f.main);
    await installDeps(f.repo, main, assert.fail, undefined, opts);
    assert.equal(clones[0], mainModules);
    assert.equal(await hasInstalledDeps(main, f.hashes.get('main')!), true);

    const source = await prepareWorktree(f.repo, 'slot-1', f.shas.get('b')!);
    const sourceModules = await makeModules(source, '工作树');
    const target = await prepareWorktree(f.repo, 'slot-2', f.shas.get('b')!);
    await fs.writeFile(path.join(source, '.branch-lens-lockhash'), f.hashes.get('main')!);
    const additional = path.join(f.dir, 'extra');
    await fs.mkdir(additional);
    await fs.writeFile(path.join(additional, 'package-lock.json'), 'b');
    const extraModules = await makeModules(additional, '注入工作树');
    clones.length = 0;
    await installDeps(f.repo, target, assert.fail, undefined, { ...opts, extraWorktreePaths: [additional] });
    assert.equal(clones[0], extraModules, '标记与锁不一致的工作树不能复用');
    assert.equal(await hasInstalledDeps(target, f.hashes.get('b')!), true);

    await fs.rm(sourceModules, { recursive: true });
    await fs.rm(path.join(target, 'node_modules'), { recursive: true });
    clones.length = 0;
    await installDeps(f.repo, target, assert.fail, undefined, opts);
    assert.deepEqual(clones, [path.join(depsCachePath(f.repo), f.hashes.get('b')!, 'node_modules')]);
    assert.equal(await fs.readFile(path.join(target, 'node_modules', 'fixture'), 'utf8'), '注入工作树');

    const cSource = await prepareWorktree(f.repo, 'slot-3', f.shas.get('c')!);
    const cModules = await makeModules(cSource, '同仓工作树');
    const cDest = await prepareWorktree(f.repo, 'slot-4', f.shas.get('c')!);
    clones.length = 0;
    await installDeps(f.repo, cDest, assert.fail, undefined, opts);
    assert.equal(clones[0], cModules);
    assert.deepEqual(phases, Array.from({ length: 4 }, () => 'cloning:正在零拷贝复用依赖…'));
    assert.equal((await inspectDepsCache(f.repo)).cacheEntries, 3);
    assert.deepEqual(await npmCalls(), []);
});

test('快照索引整理脏记录，LRU 保留刚命中条目，并发发布和失败回滚保持原子性', async t => {
    const f = await fixture(t);
    const src = await makeModules(f.repo, 'four');
    const keys = Array.from({ length: 8 }, (_, index) => String(index).repeat(64));
    const save = (hash: string, clone = copyDepsDir) => saveDepsSnapshot(f.repo, { hash, manager: 'npm' }, src, clone);
    for (const hash of keys.slice(0, 4)) await save(hash);
    await useCachedDeps(f.repo, keys[0], async dir => assert.equal(await fs.readFile(path.join(dir, 'fixture'), 'utf8'), 'four'));
    await Promise.all([save(keys[4]), save(keys[4])]);
    assert.deepEqual([...await listCachedDeps(f.repo)].sort(), [keys[0], keys[2], keys[3], keys[4]]);
    assert.deepEqual(await inspectDepsCache(f.repo), { cacheEntries: 4, cacheBytes: 16 });
    const root = depsCachePath(f.repo);
    const index = path.join(root, 'index.json');
    const before = await fs.readFile(index, 'utf8');
    assert.equal((await fs.stat(index)).mode & 0o777, 0o600);
    await assert.rejects(save(keys[5], async (_, dest) => {
        await fs.mkdir(dest);
        throw new Error('模拟克隆失败');
    }), /模拟克隆失败/);
    const rename = fs.rename;
    const restore = t.mock.method(fs, 'rename', async (source: string, dest: string) => {
        if (dest === index) throw new Error('模拟索引写入失败');
        await rename(source, dest);
    });
    try { await assert.rejects(save(keys[6]), /模拟索引写入失败/); }
    finally { restore.mock.restore(); }
    const abort = new AbortController();
    await assert.rejects(saveDepsSnapshot(f.repo, { hash: keys[6], manager: 'npm' }, src, async (_, dest) => {
        await fs.mkdir(dest);
        abort.abort();
    }, { signal: abort.signal }), { name: 'AbortError' });
    assert.equal(await fs.readFile(index, 'utf8'), before);
    assert.deepEqual((await fs.readdir(root)).sort(), [keys[0], keys[2], keys[3], keys[4], 'index.json']);
    assert.throws(() => save('../escape'), /无效的依赖快照键/);
    await fs.rm(path.join(root, keys[2]), { recursive: true });
    assert.deepEqual(await inspectDepsCache(f.repo), { cacheEntries: 3, cacheBytes: 12 });
    await saveDepsSnapshot(f.repo, { hash: keys[7], manager: 'npm' }, src, copyDepsDir, { maxEntries: 2 });
    assert.deepEqual([...await listCachedDeps(f.repo)].sort(), [keys[4], keys[7]]);
});

test('新增锁复用主仓种子、最新快照或原有依赖，按包管理器参数增量安装', async t => {
    const f = await fixture(t, { b: 'b', c: 'c', d: 'd' });
    const npmCalls = await fakeNpm(t, f.dir);
    for (const manager of ['npm', 'pnpm', 'yarn', 'bun'] as const) {
        const expected = manager === 'npm' ? ['install', '--prefer-offline', '--no-audit', '--no-fund']
            : manager === 'bun' ? ['install'] : ['install', '--prefer-offline'];
        assert.deepEqual(buildPackageManagerInstallArgs(manager), expected);
    }
    const mainModules = await makeModules(f.repo, '主仓种子');
    const phases: string[] = [];
    const opts = {
        platform: 'darwin' as const, cloneDirFn: copyDepsDir, lowPriority: true,
        onPhase: (phase: string, message: string) => phases.push(`${phase}:${message}`)
    };
    const b = await prepareWorktree(f.repo, 'slot-0', f.shas.get('b')!);
    await installDeps(f.repo, b, assert.fail, undefined, opts);
    await fs.rm(mainModules, { recursive: true });
    const c = await prepareWorktree(f.repo, 'slot-1', f.shas.get('c')!);
    await installDeps(f.repo, c, assert.fail, undefined, opts);
    const d = await prepareWorktree(f.repo, 'slot-2', f.shas.get('d')!);
    await makeModules(d, '原地种子');
    await installDeps(f.repo, d, assert.fail, undefined, opts);
    assert.deepEqual((await npmCalls()).map(({ seed, argv }) => [seed, argv]),
        ['主仓种子', 'b', '原地种子'].map(seed => [seed, buildPackageManagerInstallArgs('npm')]));
    assert.deepEqual(phases, Array.from({ length: 3 }, () => 'seeding:正在基于现有依赖增量安装…'));
    assert.deepEqual([...await listCachedDeps(f.repo)], [f.hashes.get('b'), f.hashes.get('c'), f.hashes.get('d')]);
    assert.equal(await hasInstalledDeps(d, f.hashes.get('d')!), true);
});

test('默认单槽只准备当前 HEAD，仍清理历史工作树', async t => {
    const f = await fixture(t, { b: 'b', c: 'c' });
    await makeModules(f.repo, '主仓');
    const orphan = worktreeSlotPath(f.repo, f.main.slice(0, 7));
    await fs.mkdir(orphan, { recursive: true });
    const trace = path.join(f.dir, 'git-trace');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);
    const seen: string[] = [];
    const pool = new InstancePool(undefined, [], undefined, undefined, undefined, {
        install: async (repo, cwd) => {
            seen.push((await readPackageManagerLock(cwd)).hash);
            await completeInstall(repo, cwd);
        }
    });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    pool.schedulePrewarm(f.repo);
    t.mock.timers.tick(800);
    t.mock.timers.reset();
    try {
        await waitFor(() => hasInstalledDeps(worktreeSlotPath(f.repo, 'slot-0'), f.hashes.get('main')!), '当前 HEAD 单槽预热未完成');
        assert.deepEqual(seen, [f.hashes.get('main')]);
        assert.deepEqual(await fs.readdir(path.dirname(orphan)), ['slot-0']);
        assert.doesNotMatch(await fs.readFile(trace, 'utf8'), /for-each-ref/);
        assert.equal((await pool.getDepsPrewarmStatus(f.repo)).enabled, false);
    } finally {
        await pool.dispose();
    }
});

const statusEndpoint = '/api/repo/deps-prewarm/status';
const clearEndpoint = '/api/repo/deps-cache/clear';
const selectEndpoint = '/api/repo/select';

function testApp(deps: PoolDepsOptions = {}, allocate = async (): Promise<number> => assert.fail('预热不能分配预览端口')) {
    const app = createApp({ serverPort: 14950, poolDepsOptions: deps, poolAllocatePortFn: allocate });
    const request = (url: string, method: string, body: object) =>
        app.app.request(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const close = () => Promise.all([app.pool.dispose(), app.closeChronicleEnrichment()]);
    const status = async () => await (await app.app.request(statusEndpoint)).json() as DepsPrewarmStatus;
    return { ...app, request, close, status };
}

test('选仓校验和持久化预热开关、SSE 与 GET 状态准确、同锁去重且不启动预览', async t => {
    const f = await fixture(t, { b: 'b', 'same-main': 'main' });
    await makeModules(f.repo, 'main');
    const calls: string[] = [];
    const enter = deferred<AbortSignal>();
    const finish = deferred();
    const server = testApp({
        cloneDirFn: copyDepsDir,
        install: async (repo, cwd, _, command, options) => {
            const opts = options as { lowPriority?: boolean; signal: AbortSignal };
            assert.equal(command, undefined);
            assert.equal(opts.lowPriority, true);
            assert.equal(cwd, prewarmWorktreePath(repo));
            calls.push((await readPackageManagerLock(cwd)).hash);
            enter.resolve(opts.signal);
            await finish.promise;
            await completeInstall(repo, cwd);
        }
    });
    const sse = new AbortController();
    try {
        assert.deepEqual(await server.status(), emptyDepsPrewarmStatus());
        const noCommit = path.join(f.dir, 'empty');
        await fs.mkdir(noCommit);
        await f.run('-C', noCommit, 'init', '-q');
        await server.store.select(noCommit);
        assert.deepEqual(await server.status(), emptyDepsPrewarmStatus());
        const invalid = await server.request(selectEndpoint, 'POST', { repoPath: f.repo, prewarmAllBranches: 'true' });
        assert.equal(invalid.status, 400);
        assert.match((await invalid.json()).error, /prewarmAllBranches 必须为布尔值/);
        assert.equal((await server.request(selectEndpoint, 'POST', { repoPath: f.repo })).status, 200);
        assert.equal((await server.status()).enabled, false);
        const response = await server.app.request('/api/events', { signal: sse.signal });
        let frames = '';
        const stream = (async () => {
            for await (const chunk of response.body! as unknown as AsyncIterable<Uint8Array>) {
                frames += Buffer.from(chunk).toString('utf8');
            }
        })();
        assert.equal((await server.request(selectEndpoint, 'POST', { repoPath: f.repo, prewarmAllBranches: true })).status, 200);
        const installSignal = await enter.promise;
        assert.deepEqual(calls, [f.hashes.get('b')]);
        assert.deepEqual(await server.status(), {
            repoHash: repoHash(f.repo), enabled: true, running: true, totalLocks: 2, readyLocks: 1,
            currentBranch: 'b', currentPhase: 'installing', cacheEntries: 1, cacheBytes: 4
        });
        await withRepoLock(f.repo, async () => assert.equal((await server.status()).running, true));
        assert.equal(await fs.stat(path.dirname(worktreeSlotPath(f.repo, 'slot-0'))).then(() => true, () => false), false);
        const saved = await server.request('/api/config', 'PUT', {
            ai: { model: 'updated-model' },
            repoConfig: { prewarmAllBranches: true, devCommand: 'node alternate-dev.mjs' },
            agent: {}
        });
        assert.equal(saved.status, 200);
        assert.equal(installSignal.aborted, false, '保存其他设置不应中断安装');
        const afterSave = await server.status();
        assert.equal(afterSave.running, true);
        assert.equal(afterSave.currentBranch, 'b');
        finish.resolve();
        await waitFor(() => frames.includes('"currentPhase":"done"'), 'SSE 缺少预热结束事件');
        assert.match(frames, /event: deps-prewarm:update\ndata: .*"currentPhase":"scanning"/);
        assert.match(frames, /event: deps-prewarm:update\ndata: .*"readyLocks":2.*"currentPhase":"done"/);
        sse.abort();
        await stream;
        assert.equal((await server.status()).readyLocks, 2);
        assert.equal((await server.status()).cacheEntries, 2);
        assert.deepEqual(calls, [f.hashes.get('b')], '保存其他设置不应重启安装');
        assert.deepEqual([...server.pool.instances], []);
        assert.equal(await fs.stat(prewarmWorktreePath(f.repo)).then(() => true, () => false), false);

        assert.equal((await server.request(selectEndpoint, 'POST', { repoPath: f.repo })).status, 200);
        assert.equal((await new ConfigStore().getRepoConfig(f.repo)).prewarmAllBranches, true);
        const invalidUpdate = await server.request('/api/config', 'PUT', { repoConfig: { prewarmAllBranches: null } });
        assert.equal(invalidUpdate.status, 400);
        assert.equal((await invalidUpdate.json()).error, '后台预加载所有分支依赖开关必须为布尔值');
        assert.equal((await server.request('/api/config', 'PUT', { repoConfig: { prewarmAllBranches: false } })).status, 200);
        assert.equal((await new ConfigStore().getRepoConfig(f.repo)).prewarmAllBranches, false);
        assert.equal((await server.status()).running, false);
    } finally {
        sse.abort();
        finish.resolve();
        await server.close();
    }
});

test('全分支实际安装路径在非 macOS 生成可复用快照，预热完成后前台免安装', {
    skip: process.platform === 'win32'
}, async t => {
    const f = await fixture(t, { b: 'b' });
    await makeModules(f.repo, 'main');
    const npmCalls = await fakeNpm(t, f.dir);
    let previewStarts = 0;
    const pool = new InstancePool(undefined, [], undefined, async () => {
        previewStarts++;
        throw new Error('已进入预览启动阶段');
    }, undefined, { platform: 'linux' });
    const config = { prewarmAllBranches: true };
    try {
        pool.schedulePrewarm(f.repo, config);
        await waitFor(async () => (await pool.getDepsPrewarmStatus(f.repo)).currentPhase === 'done', '预热未完成');
        assert.equal(previewStarts, 0);
        assert.deepEqual(await npmCalls(), [{
            cwd: prewarmWorktreePath(f.repo), argv: buildPackageManagerInstallArgs('npm'), seed: 'main'
        }]);
        assert.deepEqual([...await listCachedDeps(f.repo)], [f.hashes.get('b')]);
        const instance = await pool.start(f.repo, 'b', { config, waitReady: true });
        assert.match(instance.statusMessage, /已进入预览启动阶段/);
        assert.equal(previewStarts, 1);
        assert.equal((await npmCalls()).length, 1);
        assert.equal(await hasInstalledDeps(instance.worktreePath!, f.hashes.get('b')!), true);
    } finally {
        await pool.dispose();
    }
});

test('前台接管同锁安装，重放并转发日志，关闭后台后继续且只安装一次', async t => {
    const f = await fixture(t, { b: 'b' });
    await makeModules(f.repo, 'main');
    const started = deferred();
    const release = deferred();
    const adopted = deferred();
    let installs = 0;
    let flightSignal: AbortSignal | undefined;
    const pool = new InstancePool(undefined, [], undefined, async () => { throw new Error('已进入预览启动阶段'); }, undefined, {
        cloneDirFn: copyDepsDir,
        install: async (repo, cwd, log, _, options) => {
            const opts = options as { signal: AbortSignal };
            flightSignal = opts.signal;
            installs++;
            log('已有安装日志');
            started.resolve();
            await release.promise;
            opts.signal.throwIfAborted();
            log('实时安装日志');
            await completeInstall(repo, cwd);
        }
    });
    pool.on('instance:update', instance => {
        if (instance.statusMessage === '正在接管后台依赖预热…') adopted.resolve();
    });
    let foreground: ReturnType<typeof pool.start> | undefined;
    try {
        pool.schedulePrewarm(f.repo, { prewarmAllBranches: true });
        await started.promise;
        foreground = pool.start(f.repo, 'b', { waitReady: true });
        await adopted.promise;
        await pool.cancelPrewarm(f.repo, { prewarmAllBranches: false });
        assert.equal((await pool.getDepsPrewarmStatus(f.repo)).running, false);
        assert.equal(flightSignal?.aborted, false);
        release.resolve();
        const instance = await foreground;
        assert.match(instance.statusMessage, /已进入预览启动阶段/);
        assert.deepEqual(instance.logs, ['已有安装日志', '实时安装日志']);
        assert.equal(installs, 1);
        assert.equal(await hasInstalledDeps(instance.worktreePath!, f.hashes.get('b')!), true);
        await waitFor(async () => !await fs.stat(prewarmWorktreePath(f.repo)).then(() => true, () => false),
            '依赖交接后应清理预热工作树');
    } finally {
        release.resolve();
        await pool.dispose();
        await foreground;
    }
});

test('后台缺失锁严格串行，前台不同锁安装使下一轮进入暂停，完成后继续', async t => {
    const f = await fixture(t, { b: 'b', c: 'c', d: 'd' });
    await makeModules(f.repo, 'main');
    const bStarted = deferred();
    const dStarted = deferred();
    const freeB = deferred();
    const freeD = deferred();
    const paused = deferred();
    const done = deferred<DepsPrewarmStatus>();
    const order: string[] = [];
    let background = 0;
    let maxBackground = 0;
    const pool = new InstancePool(undefined, [], undefined, async () => { throw new Error('已进入预览启动阶段'); }, undefined, {
        cloneDirFn: copyDepsDir,
        install: async (repo, cwd, _, __, options) => {
            const opts = options as { lowPriority?: boolean; signal: AbortSignal; branchHint: string };
            order.push(opts.branchHint);
            if (opts.lowPriority) maxBackground = Math.max(maxBackground, ++background);
            try {
                if (opts.branchHint === 'b') {
                    bStarted.resolve();
                    await freeB.promise;
                }
                if (opts.branchHint === 'd') {
                    assert.equal(opts.lowPriority, undefined);
                    dStarted.resolve();
                    await freeD.promise;
                }
                opts.signal.throwIfAborted();
                await completeInstall(repo, cwd);
            } finally {
                if (opts.lowPriority) background--;
            }
        }
    });
    pool.on('deps-prewarm:update', (status: DepsPrewarmStatus) => {
        if (status.currentPhase === 'paused') paused.resolve();
        if (status.currentPhase === 'done') done.resolve(status);
    });
    let foreground: ReturnType<typeof pool.start> | undefined;
    try {
        pool.schedulePrewarm(f.repo, { prewarmAllBranches: true });
        await bStarted.promise;
        foreground = pool.start(f.repo, 'd', { waitReady: true });
        await dStarted.promise;
        freeB.resolve();
        await paused.promise;
        assert.deepEqual(order, ['b', 'd']);
        assert.equal((await pool.getDepsPrewarmStatus(f.repo)).readyLocks, 2);
        freeD.resolve();
        assert.equal((await done.promise).readyLocks, 4);
        assert.deepEqual(order, ['b', 'd', 'c']);
        assert.equal(maxBackground, 1);
        assert.match((await foreground).statusMessage, /已进入预览启动阶段/);
    } finally {
        freeB.resolve();
        freeD.resolve();
        await pool.dispose();
        await foreground;
    }
});

test('关闭开关、切仓和清缓存均中止后台安装进程树', { skip: process.platform === 'win32' }, async t => {
    for (const action of ['关闭开关', '切仓', '清缓存']) {
        await t.test(action, async t => {
            const f = await fixture(t, { b: 'b' });
            const mainModules = await makeModules(f.repo, '1234');
            const server = testApp({ terminateGraceMs: 400, cloneDirFn: copyDepsDir });
            const pidFile = path.join(f.dir, 'pids.json');
            const child = `
const fs = require('node:fs');
fs.writeFileSync(process.argv[1], JSON.stringify([process.ppid, process.pid]));
setInterval(() => {}, 1000);
`;
            const parent = `
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', ${JSON.stringify(child)}, ${JSON.stringify(pidFile)}], { stdio: 'ignore' });
process.on('SIGTERM', () => { child.kill(); });
child.on('exit', () => process.exit(0));
`;
            const script = path.join(f.dir, 'install.cjs');
            await fs.writeFile(script, parent);
            try {
                await server.store.select(f.repo);
                await server.store.update({ repoConfig: { installCommand: `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)}` } });
                const next = path.join(f.dir, 'next');
                await f.run('clone', '-q', '--', f.repo, next);
                const lock = await readPackageManagerLock(f.repo);
                await saveDepsSnapshot(f.repo, lock, mainModules, copyDepsDir);
                assert.equal((await server.request('/api/config', 'PUT', { repoConfig: { prewarmAllBranches: true } })).status, 200);
                const [parentPid, childPid] = await waitFor(async () =>
                    JSON.parse(await fs.readFile(pidFile, 'utf8').catch(error => {
                        if (error.code === 'ENOENT') return 'null';
                        throw error;
                    })) as number[] | null, '安装父子进程未启动');
                process.kill(parentPid, 0);
                process.kill(childPid, 0);
                assert.equal((await server.status()).running, true);
                const denied = await server.app.request(clearEndpoint, { method: 'POST', headers: { Origin: 'https://example.test' } });
                assert.equal(denied.status, 403);
                if (action === '关闭开关') {
                    const result = await server.request('/api/config', 'PUT', { repoConfig: { prewarmAllBranches: false } });
                    assert.equal(result.status, 200);
                    assert.equal((await server.status()).enabled, false);
                } else if (action === '切仓') {
                    const result = await server.request(selectEndpoint, 'POST', { repoPath: next });
                    assert.equal(result.status, 200);
                    assert.equal((await server.status()).repoHash, repoHash(next));
                } else {
                    const result = await server.request(clearEndpoint, 'POST', {});
                    assert.equal(result.status, 200);
                    assert.deepEqual(await result.json(), {
                        ok: true, removedEntries: 1, freedBytes: 4, status: emptyDepsPrewarmStatus(repoHash(f.repo), true)
                    });
                    assert.deepEqual(await inspectDepsCache(f.repo), { cacheEntries: 0, cacheBytes: 0 });
                }
                assert.throws(() => process.kill(parentPid, 0), { code: 'ESRCH' });
                assert.throws(() => process.kill(childPid, 0), { code: 'ESRCH' });
                assert.equal((await server.status()).running, false);
                assert.equal(await fs.stat(prewarmWorktreePath(f.repo)).then(() => true, () => false), false);
                assert.doesNotMatch(await f.run('worktree', 'list', '--porcelain'), /prewarm-worktree/);
            } finally {
                await server.close();
            }
        });
    }
});

test('孤儿清理保留现行槽位和规范化活跃路径，移除已注册及未注册历史工作树', async t => {
    const f = await fixture(t);
    const slot = await prepareWorktree(f.repo, 'slot-0', f.main);
    const registered = await prepareWorktree(f.repo, 'a'.repeat(40), f.main);
    const active = await prepareWorktree(f.repo, 'c'.repeat(7), f.main);
    const unregistered = worktreeSlotPath(f.repo, 'b'.repeat(7));
    await fs.mkdir(unregistered);
    const outside = path.join(f.dir, 'outside');
    await fs.mkdir(outside);
    const alias = path.join(f.dir, 'active-alias');
    await fs.symlink(active, alias, 'dir');
    const link = worktreeSlotPath(f.repo, 'old-link');
    await fs.symlink(outside, link, 'dir');
    assert.equal(await cleanOrphanWorktrees(f.repo, new Set([alias])), 2);
    const registeredPaths = await f.run('worktree', 'list', '--porcelain');
    assert.ok(registeredPaths.includes(slot));
    assert.ok(registeredPaths.includes(active));
    assert.ok(!registeredPaths.includes(registered));
    assert.equal(await f.run('-C', slot, 'rev-parse', 'HEAD'), f.main);
    assert.equal(await f.run('-C', active, 'rev-parse', 'HEAD'), f.main);
    assert.equal((await fs.readdir(path.join(f.repo, '.git', 'worktrees'))).length, 2);
    assert.deepEqual((await fs.readdir(path.dirname(slot))).sort(), [path.basename(active), 'old-link', 'slot-0']);
    assert.equal((await fs.stat(outside)).isDirectory(), true);
});
