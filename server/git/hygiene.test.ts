import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, access, rm, realpath } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createApp } from '../app.js';
import { deleteBranch, undoBranchDelete, type UndoDeleteRecord } from './hygiene.js';
import { prepareWorktree, removeWorktreeUnlocked } from './worktree.js';
import { git, repoHash, snapshotFolder } from './tree.js';
import { buildDeletePlan } from './branchDeletePlan.js';
import { HttpError } from '../http/errors.js';
import { BRANCH_DELETED_START_CANCEL_MSG } from '../runner/pool.js';
import type { BusEvent } from '../events/bus.js';
import type {
    BranchDeletePlan,
    BranchDeleteResult,
    BranchUndoDeleteResult,
    StaleBranchItem
} from '../types.js';

function gitSync(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
    return execFileSync('git', ['-C', cwd, ...args], {
        encoding: 'utf8',
        env: env ? { ...process.env, ...env } : process.env
    }).trim();
}

async function pathExists(target: string): Promise<boolean> {
    try {
        await access(target);
        return true;
    }
    catch {
        return false;
    }
}

function isProcessAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return (error as NodeJS.ErrnoException).code !== 'ESRCH';
    }
}

function deferred<T = void>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

async function setupFixtureRepo() {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-hygiene-'));
    const previousHome = process.env.BRANCH_LENS_HOME;
    const tempHome = path.join(root, 'home');
    process.env.BRANCH_LENS_HOME = tempHome;

    const bareRemote = path.join(root, 'origin.git');
    await mkdir(bareRemote);
    gitSync(bareRemote, ['init', '--bare']);

    const repoDir = path.join(root, 'repo');
    await mkdir(repoDir);
    gitSync(repoDir, ['init', '-b', 'main']);
    gitSync(repoDir, ['config', 'user.email', 'hygiene@example.com']);
    gitSync(repoDir, ['config', 'user.name', '分支卫生测试']);
    gitSync(repoDir, ['remote', 'add', 'origin', bareRemote]);

    await writeFile(path.join(repoDir, 'README.md'), '初始内容\n');
    gitSync(repoDir, ['add', '.']);
    gitSync(repoDir, ['commit', '-m', '初始提交']);
    gitSync(repoDir, ['push', '-u', 'origin', 'main']);

    const realRepo = await realpath(repoDir);
    const hash = repoHash(realRepo);

    const cleanup = async () => {
        if (previousHome === undefined)
            delete process.env.BRANCH_LENS_HOME;
        else
            process.env.BRANCH_LENS_HOME = previousHome;
        await rm(root, { recursive: true, force: true });
    };

    return { root, tempHome, bareRemote, repoDir: realRepo, hash, cleanup };
}

test('布尔参数强校验：force 与 deleteRemote 拒绝字符串/数字/null 等非布尔值，返回 400', async () => {
    const fx = await setupFixtureRepo();
    try {
        gitSync(fx.repoDir, ['branch', 'feat/bool-check', 'main']);
        const { app, store } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        const badValues: unknown[] = ['false', 'true', 0, 1, null];
        for (const bad of badValues) {
            const resForce = await app.request('/api/branches/delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ ref: 'feat/bool-check', force: bad })
            });
            assert.equal(resForce.status, 400, `force=${JSON.stringify(bad)} 应返回 400`);
            assert.match((await resForce.json() as { error: string }).error, /布尔值/);

            const resRemote = await app.request('/api/branches/delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ ref: 'feat/bool-check', deleteRemote: bad })
            });
            assert.equal(resRemote.status, 400, `deleteRemote=${JSON.stringify(bad)} 应返回 400`);
            assert.match((await resRemote.json() as { error: string }).error, /布尔值/);
        }

        const heads = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.ok(heads.includes('feat/bool-check'));
    }
    finally {
        await fx.cleanup();
    }
});

test('BL-QA-09/17 外部 worktree 在删除预检中硬阻断，已删除的基准分支回退到 main', async t => {
    const f = await setupFixtureRepo();
    t.after(f.cleanup);
    const { app, store, pool, closeChronicleEnrichment } = createApp({ serverPort: 14950 });
    t.after(closeChronicleEnrichment);
    await store.select(f.repoDir);
    await store.update({ repoConfig: { baseBranch: 'deleted-base' } });
    const ref = 'feat/occupied';
    await git(f.repoDir, 'branch', ref);
    await git(f.repoDir, 'push', '-u', 'origin', ref);
    const remoteSha = await git(f.bareRemote, 'rev-parse', 'refs/heads/' + ref);
    const worktree = path.join(await realpath(f.root), 'external worktree');
    await git(f.repoDir, 'worktree', 'add', worktree, ref);
    const snapshot = path.join(f.tempHome, 'snapshots', f.hash, snapshotFolder(ref, remoteSha));
    await mkdir(snapshot, { recursive: true });
    const thumbnail = path.join(snapshot, 'thumbnail.png');
    await writeFile(thumbnail, '缓存数据');
    const undoFile = path.join(f.tempHome, 'projects', f.hash, 'undo.json');
    try {
        const deps = { pool, baseBranchOverride: 'deleted-base' };
        const plan = await buildDeletePlan(f.repoDir, ref, deps);
        assert.equal(plan.baseBranch, 'main');
        assert.equal(plan.plan.isMerged, true);
        assert.equal(plan.plan.canDelete, false);
        assert.equal(plan.plan.blockers.length, 1);
        assert.match(plan.plan.blockers[0], /正在外部 worktree.*请先移除或切换/);
        assert.ok(plan.plan.blockers[0].includes(worktree));
        assert.ok(plan.plan.cacheDirs.includes(snapshot));
        assert.deepEqual(plan.plan.worktrees, []);
        const readRemoteSha = t.mock.fn(async () => remoteSha);
        const writePendingUndo = t.mock.fn(async () => {});
        const request = { ref, force: true, deleteRemote: true };
        await assert.rejects(deleteBranch(f.repoDir, request, { ...deps, hooks: { readRemoteSha, writePendingUndo } }),
            { status: 409, message: plan.plan.blockers[0] });
        assert.equal(readRemoteSha.mock.callCount(), 0);
        assert.equal(writePendingUndo.mock.callCount(), 0);
        const response = await app.request('/api/branches/delete', { method: 'POST',
            headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) });
        assert.equal(response.status, 409);
        assert.deepEqual(await response.json(), { error: plan.plan.blockers[0] });
        assert.equal(await readFile(thumbnail, 'utf8'), '缓存数据');
        assert.equal(await git(f.repoDir, 'rev-parse', 'refs/heads/' + ref), remoteSha);
        assert.equal(await git(f.bareRemote, 'rev-parse', 'refs/heads/' + ref), remoteSha);
        assert.equal(await pathExists(undoFile), false);
    }
    finally {
        await git(f.repoDir, 'worktree', 'remove', '--force', worktree);
    }
    const unblocked = await buildDeletePlan(f.repoDir, ref, { pool, baseBranchOverride: 'deleted-base' });
    assert.equal(unblocked.plan.canDelete, true);
    assert.deepEqual(unblocked.plan.blockers, []);
});

test('delete-plan 纯只读、已合并分支删除与缓存清理、同 SHA detached worktree 保留、撤销恢复与 409', async () => {
    const fx = await setupFixtureRepo();
    try {
        gitSync(fx.repoDir, ['checkout', '-b', 'feature/merged']);
        await writeFile(path.join(fx.repoDir, 'merged.txt'), '已合并改动\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', '已合并提交']);
        const mergedSha = gitSync(fx.repoDir, ['rev-parse', 'HEAD']);
        gitSync(fx.repoDir, ['checkout', 'main']);
        gitSync(fx.repoDir, ['merge', '--no-ff', 'feature/merged', '-m', '合并 feature/merged']);
        gitSync(fx.repoDir, ['branch', 'keep/other', 'main']);

        const slot = createHash('sha256').update('feature/merged').digest('hex').slice(0, 16);
        const ownedWtPath = await prepareWorktree(fx.repoDir, slot, mergedSha);
        const otherBranchSlot = createHash('sha256').update('keep/other').digest('hex').slice(0, 16);
        const otherBranchWtPath = await prepareWorktree(fx.repoDir, otherBranchSlot, mergedSha);
        const customDetachedWtPath = await prepareWorktree(fx.repoDir, 'custom_same_sha_slot', mergedSha);

        const refHash = createHash('sha256').update('feature/merged').digest('hex').slice(0, 8);
        const snapDir = path.join(fx.tempHome, 'snapshots', fx.hash, `feature_merged_${refHash}_${mergedSha.slice(0, 7)}`);
        await mkdir(snapDir, { recursive: true });
        await writeFile(path.join(snapDir, 'thumbnail.png'), 'png');

        const cacheDir = path.join(fx.tempHome, 'cache', fx.hash, 'aaaa1111bbbb2222');
        await mkdir(cacheDir, { recursive: true });
        await writeFile(path.join(cacheDir, 'result.json'), JSON.stringify({
            baseRef: 'main',
            targetRef: 'feature/merged',
            targetSha: mergedSha,
            summary: '测试批注',
            createdAt: new Date().toISOString()
        }));

        const otherCacheDir = path.join(fx.tempHome, 'cache', fx.hash, 'cccc3333dddd4444');
        await mkdir(otherCacheDir, { recursive: true });
        await writeFile(path.join(otherCacheDir, 'result.json'), JSON.stringify({
            baseRef: 'main',
            targetRef: 'keep/other',
            summary: '其他分支批注',
            createdAt: new Date().toISOString()
        }));

        const analysisDir = path.join(fx.tempHome, 'branch-analysis', fx.hash);
        await mkdir(analysisDir, { recursive: true });
        const analysisFile = path.join(analysisDir, '1234567890abcdef.json');
        await writeFile(analysisFile, JSON.stringify({
            ref: 'feature/merged',
            sha: mergedSha,
            summary: '已合并分析',
            createdAt: new Date().toISOString()
        }));
        const otherAnalysisFile = path.join(analysisDir, 'fedcba0987654321.json');
        await writeFile(otherAnalysisFile, JSON.stringify({
            ref: 'keep/other',
            sha: mergedSha,
            summary: '保留分析',
            createdAt: new Date().toISOString()
        }));

        const { app, store, bus } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        const events: BusEvent[] = [];
        const unsub = bus.subscribe(e => events.push(e));
        try {
            const refsBefore = gitSync(fx.repoDir, ['for-each-ref']);
            const wtBefore = gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']);

            const planRes = await app.request(`/api/branches/${encodeURIComponent('feature/merged')}/delete-plan`);
            assert.equal(planRes.status, 200);
            const plan = await planRes.json() as BranchDeletePlan;
            assert.equal(plan.ref, 'feature/merged');
            assert.equal(plan.sha, mergedSha);
            assert.equal(plan.isMerged, true);
            assert.equal(plan.hasRemote, false);
            assert.equal(plan.worktrees.length, 1);
            assert.equal(plan.worktrees[0], await realpath(ownedWtPath));
            assert.equal(plan.cacheDirs.length, 3);
            assert.ok(plan.warnings.some(w => /同 SHA/.test(w) && /保留/.test(w)));

            assert.equal(gitSync(fx.repoDir, ['for-each-ref']), refsBefore);
            assert.equal(gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']), wtBefore);

            const delRes = await app.request('/api/branches/delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ ref: 'feature/merged' })
            });
            assert.equal(delRes.status, 200);
            const delResult = await delRes.json() as BranchDeleteResult;
            assert.equal(delResult.ref, 'feature/merged');
            assert.equal(delResult.sha, mergedSha);
            assert.ok(delResult.undoToken.length > 0);
            assert.equal(delResult.deleted[delResult.deleted.length - 1], '本地分支:feature/merged');

            const localBranches = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
            assert.ok(!localBranches.includes('feature/merged'));
            assert.equal(await pathExists(ownedWtPath), false);
            assert.equal(await pathExists(otherBranchWtPath), true);
            assert.equal(await pathExists(customDetachedWtPath), true);
            assert.equal(await pathExists(snapDir), false);
            assert.equal(await pathExists(cacheDir), false);
            assert.equal(await pathExists(analysisFile), false);
            assert.equal(await pathExists(otherCacheDir), true);
            assert.equal(await pathExists(otherAnalysisFile), true);
            assert.ok(events.some(e => e.type === 'repo:update'));

            const projectDir = path.join(fx.tempHome, 'projects', fx.hash);
            const projectFiles = await readdir(projectDir);
            assert.ok(projectFiles.includes('undo.json'));
            assert.ok(!projectFiles.some(name => name.endsWith('.tmp')));
            const undoRecords = JSON.parse(await readFile(path.join(projectDir, 'undo.json'), 'utf8')) as UndoDeleteRecord[];
            assert.equal(undoRecords.find(r => r.token === delResult.undoToken)?.status, 'committed');

            const undoRes = await app.request('/api/branches/undo-delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ undoToken: delResult.undoToken })
            });
            assert.equal(undoRes.status, 200);
            const undoBody = await undoRes.json() as BranchUndoDeleteResult;
            assert.equal(undoBody.ref, 'feature/merged');
            assert.equal(undoBody.sha, mergedSha);
            assert.equal(undoBody.restored, true);
            assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/feature/merged']), mergedSha);

            const replayRes = await app.request('/api/branches/undo-delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ undoToken: delResult.undoToken })
            });
            assert.equal(replayRes.status, 404);

            const delAgainRes = await app.request('/api/branches/delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ ref: 'feature/merged' })
            });
            const delAgain = await delAgainRes.json() as BranchDeleteResult;
            const mainSha = gitSync(fx.repoDir, ['rev-parse', 'refs/heads/main']);
            gitSync(fx.repoDir, ['branch', 'feature/merged', 'main']);

            const conflictUndoRes = await app.request('/api/branches/undo-delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ undoToken: delAgain.undoToken })
            });
            assert.equal(conflictUndoRes.status, 409);
            assert.match((await conflictUndoRes.json() as { error: string }).error, /分支仍存在，无需恢复/);
            assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/feature/merged']), mainSha);

            const undoFile = path.join(projectDir, 'undo.json');
            await writeFile(undoFile, JSON.stringify([
                {
                    token: 'expired-token-1',
                    ref: 'feature/old',
                    sha: mergedSha,
                    status: 'committed',
                    deletedAt: '2020-01-01T00:00:00.000Z',
                    expiresAt: '2020-01-08T00:00:00.000Z'
                }
            ]));
            const expiredUndoRes = await app.request('/api/branches/undo-delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ undoToken: 'expired-token-1' })
            });
            assert.equal(expiredUndoRes.status, 404);
            assert.deepEqual(JSON.parse(await readFile(undoFile, 'utf8')), []);
        }
        finally {
            unsub();
        }
    }
    finally {
        await fx.cleanup();
    }
});

test('未合并拦截(409)、强制删除、禁止删除受保护分支与非法 ref', async () => {
    const fx = await setupFixtureRepo();
    try {
        gitSync(fx.repoDir, ['checkout', '-b', 'feat/unmerged']);
        await writeFile(path.join(fx.repoDir, 'wip.txt'), '未合并工作\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', '未合并提交']);
        const unmergedSha = gitSync(fx.repoDir, ['rev-parse', 'HEAD']);
        gitSync(fx.repoDir, ['checkout', '-b', 'feat/current', 'main']);

        const { app, store } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        for (const forbidden of ['main', 'feat/current', '__working__', '-flag', 'bad..ref', 'bad@{1}']) {
            assert.equal((await app.request(`/api/branches/${encodeURIComponent(forbidden)}/delete-plan`)).status, 400);
            assert.equal((await app.request('/api/branches/delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ ref: forbidden, force: true })
            })).status, 400);
        }
        assert.equal((await app.request('/api/branches/does-not-exist/delete-plan')).status, 404);

        const slot = createHash('sha256').update('feat/unmerged').digest('hex').slice(0, 16);
        const wtPath = await prepareWorktree(fx.repoDir, slot, unmergedSha);

        const rejectRes = await app.request('/api/branches/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ref: 'feat/unmerged', force: false })
        });
        assert.equal(rejectRes.status, 409);
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/feat/unmerged']), unmergedSha);
        assert.equal(await pathExists(wtPath), true);

        const forceRes = await app.request('/api/branches/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ref: 'feat/unmerged', force: true })
        });
        assert.equal(forceRes.status, 200);
        assert.equal(await pathExists(wtPath), false);
    }
    finally {
        await fx.cleanup();
    }
});

test('远程删除：ls-remote 读取远端真实 SHA（本地跟踪落后时）+ --force-with-lease 租约防覆盖 + 精确撤销命令', async () => {
    const fx = await setupFixtureRepo();
    try {
        // 1. 构造不同名 upstream：local-alias -> origin/remote-target，并在远端另建 local-alias 验证绝不拼接用户输入
        gitSync(fx.repoDir, ['checkout', '-b', 'local-alias']);
        await writeFile(path.join(fx.repoDir, 'r.txt'), '远程测试 v1\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', '推送不同名上游 v1']);
        const localOldSha = gitSync(fx.repoDir, ['rev-parse', 'HEAD']);
        gitSync(fx.repoDir, ['push', '-u', 'origin', 'local-alias:remote-target']);
        gitSync(fx.repoDir, ['push', 'origin', 'local-alias:local-alias']);
        gitSync(fx.repoDir, ['checkout', 'main']);

        // 2. 通过另一个 peer clone 往 origin/remote-target 推送新提交，但不 fetch 主仓库 → 本地跟踪引用落后于远端
        const peerDir = path.join(fx.root, 'peer');
        execFileSync('git', ['clone', fx.bareRemote, peerDir], { encoding: 'utf8' });
        gitSync(peerDir, ['config', 'user.email', 'peer@example.com']);
        gitSync(peerDir, ['config', 'user.name', '远端协作者']);
        gitSync(peerDir, ['checkout', '-b', 'remote-target', 'origin/remote-target']);
        await writeFile(path.join(peerDir, 'r.txt'), '远程测试 v2\n');
        gitSync(peerDir, ['add', '.']);
        gitSync(peerDir, ['commit', '-m', '远端协作者新提交']);
        const realRemoteSha = gitSync(peerDir, ['rev-parse', 'HEAD']);
        gitSync(peerDir, ['push', 'origin', 'remote-target']);
        assert.notEqual(realRemoteSha, localOldSha);
        // 确认主仓库的本地跟踪引用仍停留在旧 SHA
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/remotes/origin/remote-target']), localOldSha);

        const { app, store, pool } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        // 3. 删除分支并勾选 deleteRemote：应以 ls-remote 读到 realRemoteSha 落盘并成功带租约删除
        const delRes = await app.request('/api/branches/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ref: 'local-alias', force: true, deleteRemote: true })
        });
        assert.equal(delRes.status, 200);
        const delResult = await delRes.json() as BranchDeleteResult;
        assert.ok(delResult.deleted.includes('远程分支:origin/remote-target'));

        const bareRefsAfterDelete = gitSync(fx.bareRemote, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.ok(!bareRefsAfterDelete.includes('remote-target'));
        assert.ok(bareRefsAfterDelete.includes('local-alias'));

        // 撤销：恢复本地分支为 localOldSha，返回的 remoteSha 必须为真实远端 SHA，建议命令为 git push <remote> <原远端sha>:refs/heads/<branch>
        const undoRes = await app.request('/api/branches/undo-delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ undoToken: delResult.undoToken })
        });
        assert.equal(undoRes.status, 200);
        const undoBody = await undoRes.json() as BranchUndoDeleteResult;
        assert.equal(undoBody.restored, true);
        assert.equal(undoBody.ref, 'local-alias');
        assert.equal(undoBody.sha, localOldSha);
        assert.equal(undoBody.remoteRef, 'origin/remote-target');
        assert.equal(undoBody.remoteSha, realRemoteSha);
        assert.equal(undoBody.suggestedPushCommand, `git push origin ${realRemoteSha}:refs/heads/remote-target`);

        // 确认未自动推送到远端
        const bareRefsAfterUndo = gitSync(fx.bareRemote, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.ok(!bareRefsAfterUndo.includes('remote-target'));

        // 4. 租约冲突测试：读取远端 SHA 之后远端又被推送新提交 → --force-with-lease 拒绝删除，停在第 ⑥ 步且本地分支保留
        gitSync(fx.repoDir, ['checkout', '-b', 'feat/lease-check', 'main']);
        await writeFile(path.join(fx.repoDir, 'lease.txt'), 'lease v1\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', 'lease v1']);
        const leaseV1 = gitSync(fx.repoDir, ['rev-parse', 'HEAD']);
        gitSync(fx.repoDir, ['push', '-u', 'origin', 'feat/lease-check']);
        gitSync(fx.repoDir, ['checkout', 'main']);

        gitSync(peerDir, ['fetch', 'origin']);
        gitSync(peerDir, ['checkout', '-b', 'feat/lease-check', 'origin/feat/lease-check']);

        let leaseV2 = '';
        await assert.rejects(
            () => deleteBranch(fx.repoDir, { ref: 'feat/lease-check', force: true, deleteRemote: true }, {
                pool,
                hooks: {
                    afterReadRemoteSha: async (shaRead) => {
                        assert.equal(shaRead, leaseV1);
                        await writeFile(path.join(peerDir, 'lease.txt'), 'lease v2\n');
                        gitSync(peerDir, ['add', '.']);
                        gitSync(peerDir, ['commit', '-m', '远端并发新提交 v2']);
                        leaseV2 = gitSync(peerDir, ['rev-parse', 'HEAD']);
                        gitSync(peerDir, ['push', 'origin', 'feat/lease-check']);
                    }
                }
            }),
            (err: unknown) => {
                assert.ok(err instanceof HttpError);
                assert.equal(err.status, 500);
                assert.equal(err.details?.failedStep, 'delete-remote-branch');
                return true;
            }
        );

        // 本地分支保留，远端新提交 v2 也完好未被误删
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/feat/lease-check']), leaseV1);
        assert.equal(gitSync(fx.bareRemote, ['rev-parse', 'refs/heads/feat/lease-check']), leaseV2);
    }
    finally {
        await fx.cleanup();
    }
});

test('8 步删除流程故障注入（②、④、⑤、⑥、⑦、⑧ 失败）与 worktree.ts 不吞错验证', async () => {
    const fx = await setupFixtureRepo();
    try {
        const { pool } = createApp({ serverPort: 4950 });

        // 直接验证 removeWorktreeUnlocked 不吞权限错误 / 删除失败
        const orphanDir = path.join(fx.tempHome, 'projects', fx.hash, 'worktrees', 'unremovable_slot');
        await mkdir(orphanDir, { recursive: true });
        await assert.rejects(
            () => removeWorktreeUnlocked(fx.repoDir, orphanDir, {
                rm: async () => {
                    const err = new Error('EACCES: permission denied') as NodeJS.ErrnoException;
                    err.code = 'EACCES';
                    throw err;
                }
            }),
            /EACCES/
        );
        assert.equal(await pathExists(orphanDir), true);
        await rm(orphanDir, { recursive: true, force: true });

        const createBranchWithFixtures = async (name: string, withRemote = false) => {
            gitSync(fx.repoDir, ['checkout', '-b', name, 'main']);
            await writeFile(path.join(fx.repoDir, `${name.replace('/', '_')}.txt`), name);
            gitSync(fx.repoDir, ['add', '.']);
            gitSync(fx.repoDir, ['commit', '-m', `commit ${name}`]);
            const sha = gitSync(fx.repoDir, ['rev-parse', 'HEAD']);
            if (withRemote) {
                gitSync(fx.repoDir, ['push', '-u', 'origin', name]);
            }
            gitSync(fx.repoDir, ['checkout', 'main']);
            gitSync(fx.repoDir, ['merge', '--no-ff', name, '-m', `merge ${name}`]);

            const slot = createHash('sha256').update(name).digest('hex').slice(0, 16);
            const wt = await prepareWorktree(fx.repoDir, slot, sha);
            const cacheDir = path.join(fx.tempHome, 'cache', fx.hash, createHash('sha1').update(name).digest('hex').slice(0, 16));
            await mkdir(cacheDir, { recursive: true });
            await writeFile(path.join(cacheDir, 'result.json'), JSON.stringify({
                baseRef: 'main',
                targetRef: name,
                summary: name,
                createdAt: new Date().toISOString()
            }));
            return { sha, slot, wt, cacheDir };
        };

        // --- 第 ② 步失败：中止，什么都不删 ---
        const b2 = await createBranchWithFixtures('fail/step2', true);
        await assert.rejects(
            () => deleteBranch(fx.repoDir, { ref: 'fail/step2', deleteRemote: true }, {
                pool,
                hooks: { writePendingUndo: async () => { throw new Error('磁盘只读'); } }
            }),
            (err: unknown) => err instanceof HttpError && err.details?.failedStep === 'write-undo-pending' && (err.details?.completed as string[]).length === 0
        );
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/fail/step2']), b2.sha);
        assert.equal(await pathExists(b2.wt), true);
        assert.equal(await pathExists(b2.cacheDir), true);
        await deleteBranch(fx.repoDir, { ref: 'fail/step2', deleteRemote: true }, { pool });

        // --- 第 ④ 步（移除 worktree）失败：通过注入权限错误验证停在第 ④ 步且本地分支保留 ---
        const b4 = await createBranchWithFixtures('fail/step4', false);
        // 故意制造一个未注册但存在于槽位的目录，经真实 removeWorktreeUnlocked + 注入 rm EACCES 验证不吞错
        await git(fx.repoDir, 'worktree', 'remove', '--force', b4.wt);
        await mkdir(b4.wt, { recursive: true });
        await assert.rejects(
            () => deleteBranch(fx.repoDir, { ref: 'fail/step4' }, {
                pool,
                hooks: {
                    removeWorktree: (r, wtPath) => removeWorktreeUnlocked(r, wtPath, {
                        rm: async () => {
                            const err = new Error('EACCES: 拒绝访问') as NodeJS.ErrnoException;
                            err.code = 'EACCES';
                            throw err;
                        }
                    })
                }
            }),
            (err: unknown) => {
                assert.ok(err instanceof HttpError);
                assert.equal(err.status, 500);
                assert.equal(err.details?.failedStep, 'remove-worktree');
                return true;
            }
        );
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/fail/step4']), b4.sha);
        assert.equal(await pathExists(b4.wt), true);
        // 权限恢复后重试成功
        const retry4 = await deleteBranch(fx.repoDir, { ref: 'fail/step4' }, { pool });
        assert.equal(retry4.ref, 'fail/step4');
        assert.equal(await pathExists(b4.wt), false);

        // --- 第 ⑤ 步（清缓存）失败 → 本地分支仍在，pending 撤销 409，重试幂等完成 ---
        const b5 = await createBranchWithFixtures('fail/step5', false);
        await assert.rejects(
            () => deleteBranch(fx.repoDir, { ref: 'fail/step5' }, {
                pool,
                hooks: { removeCachePath: async () => { throw new Error('缓存目录被占用'); } }
            }),
            (err: unknown) => err instanceof HttpError && err.details?.failedStep === 'clean-cache'
        );
        assert.equal(await pathExists(b5.wt), false);
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/fail/step5']), b5.sha);

        const undoFile = path.join(fx.tempHome, 'projects', fx.hash, 'undo.json');
        const pendingRec5 = (JSON.parse(await readFile(undoFile, 'utf8')) as UndoDeleteRecord[]).find(r => r.ref === 'fail/step5');
        assert.equal(pendingRec5?.status, 'pending');
        await assert.rejects(
            () => undoBranchDelete(fx.repoDir, pendingRec5!.token, {}),
            (err: unknown) => err instanceof HttpError && err.status === 409 && /分支仍存在，无需恢复/.test(err.message)
        );
        const retry5 = await deleteBranch(fx.repoDir, { ref: 'fail/step5' }, { pool });
        assert.equal(retry5.ref, 'fail/step5');
        assert.equal(await pathExists(b5.cacheDir), false);

        // --- 第 ⑥ 步（删远程）失败 → 本地分支仍在，重试成功 ---
        const b6 = await createBranchWithFixtures('fail/step6', true);
        await assert.rejects(
            () => deleteBranch(fx.repoDir, { ref: 'fail/step6', deleteRemote: true }, {
                pool,
                hooks: { deleteRemoteBranch: async () => { throw new Error('远端暂时不可达'); } }
            }),
            (err: unknown) => err instanceof HttpError && err.details?.failedStep === 'delete-remote-branch'
        );
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/fail/step6']), b6.sha);
        const retry6 = await deleteBranch(fx.repoDir, { ref: 'fail/step6', deleteRemote: true }, { pool });
        assert.equal(retry6.ref, 'fail/step6');

        // --- 第 ⑦ 步（删本地分支，注入 Git 写入失败）→ 远程已删、本地仍在，重试幂等且保留远程撤销提示 ---
        const b7 = await createBranchWithFixtures('fail/step7', true);
        await assert.rejects(
            () => deleteBranch(fx.repoDir, { ref: 'fail/step7', deleteRemote: true }, {
                pool, hooks: { deleteLocalBranch: async () => { throw new Error('Git 无法写入本地引用'); } }
            }),
            (err: unknown) => {
                assert.ok(err instanceof HttpError);
                assert.equal(err.details?.failedStep, 'delete-local-branch');
                const completed = err.details?.completed as string[];
                assert.ok(completed.includes(`worktree:${b7.slot}`));
                assert.ok(completed.includes('远程分支:origin/fail/step7'));
                return true;
            }
        );
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/fail/step7']), b7.sha);
        const retry7 = await deleteBranch(fx.repoDir, { ref: 'fail/step7', deleteRemote: true }, { pool });
        const undo7 = await undoBranchDelete(fx.repoDir, retry7.undoToken, {});
        assert.equal(undo7.restored, true);
        assert.equal(undo7.remoteSha, b7.sha);
        assert.equal(undo7.suggestedPushCommand, `git push origin ${b7.sha}:refs/heads/fail/step7`);

        // --- 第 ⑧ 步（commitUndo 与 emit 失败）→ 分支已删仍返回成功+告警，pending 凭证仍可恢复 ---
        const b8 = await createBranchWithFixtures('fail/step8', false);
        const res8 = await deleteBranch(fx.repoDir, { ref: 'fail/step8' }, {
            pool,
            onRepoMutated: async () => { throw new Error('模拟 SSE 推送异常'); },
            hooks: { commitUndo: async () => { throw new Error('模拟 commit 写盘失败'); } }
        });
        assert.equal(res8.ref, 'fail/step8');
        assert.ok(res8.warnings && res8.warnings.length > 0);
        const pendingRec8 = (JSON.parse(await readFile(undoFile, 'utf8')) as UndoDeleteRecord[]).find(r => r.token === res8.undoToken);
        assert.equal(pendingRec8?.status, 'pending');
        const undo8 = await undoBranchDelete(fx.repoDir, res8.undoToken, {});
        assert.equal(undo8.restored, true);
        assert.equal(undo8.sha, b8.sha);
    }
    finally {
        await fx.cleanup();
    }
});

test('确定性并发测试：安装依赖过程中删除分支（中止子进程并等退出）+ 锁内排队启动均无死锁、无残留 worktree', { timeout: 30000 }, async () => {
    const fx = await setupFixtureRepo();
    let installPid = 0;
    const { pool } = createApp({ serverPort: 4950 });
    try {
        // --- 场景 1：确定性屏障保证删除发生在慢速安装依赖执行中 ---
        gitSync(fx.repoDir, ['branch', 'feat/race-install', 'main']);
        const pidFile = path.join(fx.root, 'install.pid');

        const installSpawned = deferred<number>();
        const onLog = (evt: { ref: string; line: string }) => {
            if (evt.ref === 'feat/race-install' && evt.line.includes('INSTALL_PID=')) {
                const pid = Number(evt.line.split('INSTALL_PID=')[1].trim());
                if (Number.isInteger(pid) && pid > 0) {
                    installSpawned.resolve(pid);
                }
            }
        };
        pool.on('instance:log', onLog);

        const fakeInstallCmd = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(
            `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); console.log('INSTALL_PID=' + process.pid); setTimeout(() => {}, 10000);`
        )}`;

        const startPromise1 = pool.start(fx.repoDir, 'feat/race-install', {
            waitReady: true,
            config: { installCommand: fakeInstallCmd, devCommand: 'node preview.mjs' }
        });

        // 确定性等待：假安装子进程已真正启动并输出 PID
        installPid = await installSpawned.promise;
        pool.off('instance:log', onLog);
        assert.equal(isProcessAlive(installPid), true);
        const wt1Path = pool.instances.get('feat/race-install')?.worktreePath;
        assert.ok(wt1Path);
        const slot1 = path.basename(wt1Path);
        assert.equal(await pathExists(wt1Path), true);

        // 在安装进行中发起删除：stopUnlocked 必须 abort 并等安装子进程完全退出，再移除 worktree
        const delRes1 = await deleteBranch(fx.repoDir, { ref: 'feat/race-install' }, { pool });
        const startRes1 = await startPromise1;

        assert.equal(delRes1.ref, 'feat/race-install');
        assert.equal(isProcessAlive(installPid), false, '删除完成前安装子进程必须已退出');
        assert.equal(startRes1.status, 'error');
        assert.equal(startRes1.error, BRANCH_DELETED_START_CANCEL_MSG);
        assert.equal(await pathExists(wt1Path), false);
        assert.doesNotMatch(gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']), new RegExp(slot1));
        assert.equal(pool.instances.has('feat/race-install'), false);

        // --- 场景 2：删除已持有锁，启动请求在锁前屏障处排队（发生在删除第 ③ 步之后）→ 锁释放后重查 ref 失败，无残留 worktree ---
        gitSync(fx.repoDir, ['branch', 'feat/race-queued', 'main']);
        const worktreesDir = path.dirname(wt1Path);
        const slotsBefore = (await readdir(worktreesDir)).sort();
        const registeredBefore = gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']);

        const enteredLocalDelete = deferred();
        const releaseLocalDelete = deferred();
        const startEnteredBeforeLock = deferred();

        const delPromise2 = deleteBranch(fx.repoDir, { ref: 'feat/race-queued' }, {
            pool,
            hooks: {
                deleteLocalBranch: async (r, ref, flag) => {
                    enteredLocalDelete.resolve();
                    await releaseLocalDelete.promise;
                    await git(r, 'branch', flag, '--', ref);
                }
            }
        });

        // 确定性等待删除进入第 ⑦ 步（此时仍持有 withRepoLock 且第 ③ 步已过）
        await enteredLocalDelete.promise;

        const startPromise2 = pool.start(fx.repoDir, 'feat/race-queued', {
            waitReady: true,
            hooks: {
                onBeforeLockAcquire: () => {
                    startEnteredBeforeLock.resolve();
                }
            }
        });
        await startEnteredBeforeLock.promise;
        // 让 launch 同步挂入 withRepoLock FIFO 队列后再放行删除
        await Promise.resolve();
        await Promise.resolve();
        releaseLocalDelete.resolve();

        const [delRes2, startRes2] = await Promise.all([delPromise2, startPromise2]);
        assert.equal(delRes2.ref, 'feat/race-queued');
        assert.equal(startRes2.status, 'error');
        assert.equal(startRes2.error, BRANCH_DELETED_START_CANCEL_MSG);
        assert.deepEqual((await readdir(worktreesDir)).sort(), slotsBefore);
        assert.equal(gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']), registeredBefore);
        assert.equal(pool.instances.has('feat/race-queued'), false);

        await pool.stopAll();
    }
    finally {
        await pool.stopAll().catch(() => {});
        if (installPid > 0 && isProcessAlive(installPid)) {
            try {
                process.kill(-installPid, 'SIGKILL');
            }
            catch {
                try {
                    process.kill(installPid, 'SIGKILL');
                }
                catch {
                }
            }
        }
        await fx.cleanup();
    }
});

test('GET /api/branches/stale：按阈值识别已合并、严重落后主干与长期未更新分支，排除主干与当前分支', async () => {
    const fx = await setupFixtureRepo();
    try {
        gitSync(fx.repoDir, ['checkout', '-b', 'stale/merged']);
        await writeFile(path.join(fx.repoDir, 'm.txt'), 'm\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', 'merged']);
        gitSync(fx.repoDir, ['checkout', 'main']);
        gitSync(fx.repoDir, ['merge', '--no-ff', 'stale/merged', '-m', '合并 stale/merged']);

        gitSync(fx.repoDir, ['checkout', '-b', 'stale/behind']);
        await writeFile(path.join(fx.repoDir, 'b.txt'), 'b\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', 'behind branch']);

        gitSync(fx.repoDir, ['checkout', 'main']);
        for (let i = 1; i <= 3; i++) {
            await writeFile(path.join(fx.repoDir, `main-${i}.txt`), `step ${i}\n`);
            gitSync(fx.repoDir, ['add', '.']);
            gitSync(fx.repoDir, ['commit', '-m', `main 前进 ${i}`]);
        }

        const oldDate = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
        gitSync(fx.repoDir, ['checkout', '-b', 'stale/old', 'main']);
        await writeFile(path.join(fx.repoDir, 'old.txt'), 'old\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', 'old branch'], {
            GIT_AUTHOR_DATE: oldDate,
            GIT_COMMITTER_DATE: oldDate
        });

        gitSync(fx.repoDir, ['checkout', '-b', 'fresh/active', 'main']);
        await writeFile(path.join(fx.repoDir, 'fresh.txt'), 'fresh\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', 'fresh work']);

        gitSync(fx.repoDir, ['checkout', 'main']);

        const { app, store } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        const res = await app.request('/api/branches/stale?days=30&behind=3');
        assert.equal(res.status, 200);
        const items = await res.json() as StaleBranchItem[];
        const byRef = new Map(items.map(i => [i.ref, i]));

        assert.equal(byRef.get('stale/merged')?.reason, '已合并');
        assert.equal(byRef.get('stale/behind')?.reason, '严重落后主干');
        assert.equal(byRef.get('stale/old')?.reason, '长期未更新');
        assert.equal(byRef.has('fresh/active'), false);
        assert.equal(byRef.has('main'), false);

        const defaultRes = await app.request('/api/branches/stale');
        assert.equal(defaultRes.status, 200);
        const defaultItems = await defaultRes.json() as StaleBranchItem[];
        assert.equal(defaultItems.some(i => i.ref === 'stale/merged'), true);
        assert.equal(defaultItems.some(i => i.ref === 'stale/old'), true);
        assert.equal(defaultItems.some(i => i.ref === 'stale/behind'), false);

        assert.equal((await app.request('/api/branches/stale?days=0')).status, 400);
        assert.equal((await app.request('/api/branches/stale?behind=1.5')).status, 400);
    }
    finally {
        await fx.cleanup();
    }
});
