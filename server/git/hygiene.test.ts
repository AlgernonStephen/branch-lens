import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, access, rm, realpath } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createApp } from '../app.js';
import { deleteBranch, undoBranchDelete, type UndoDeleteRecord } from './hygiene.js';
import { prepareWorktree } from './worktree.js';
import { repoHash } from './tree.js';
import { HttpError } from '../http/errors.js';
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

        // 分支仍完好存在
        const heads = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.ok(heads.includes('feat/bool-check'));
    }
    finally {
        await fx.cleanup();
    }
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

        // 1. 明确归属 feature/merged 的 worktree + 同 SHA 但不同用途的两个 detached worktree（均须保留）
        const slot = createHash('sha256').update('feature/merged').digest('hex').slice(0, 16);
        const ownedWtPath = await prepareWorktree(fx.repoDir, slot, mergedSha);
        const otherBranchSlot = createHash('sha256').update('keep/other').digest('hex').slice(0, 16);
        const otherBranchWtPath = await prepareWorktree(fx.repoDir, otherBranchSlot, mergedSha);
        const customDetachedWtPath = await prepareWorktree(fx.repoDir, 'custom_same_sha_slot', mergedSha);

        // 准备三类缓存 + 其他分支隔离缓存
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
            // 2. delete-plan 纯只读断言，且准确列出将移除的 worktree 与“同 SHA 但保留”告警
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

            // 3. 删除已合并分支：仅删除归属明确的 worktree，同 SHA detached worktree 全部保留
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

            // 验证 undo.json 原子写入且最终状态为 committed
            const projectDir = path.join(fx.tempHome, 'projects', fx.hash);
            const projectFiles = await readdir(projectDir);
            assert.ok(projectFiles.includes('undo.json'));
            assert.ok(!projectFiles.some(name => name.endsWith('.tmp')));
            const undoRecords = JSON.parse(await readFile(path.join(projectDir, 'undo.json'), 'utf8')) as UndoDeleteRecord[];
            assert.equal(undoRecords.find(r => r.token === delResult.undoToken)?.status, 'committed');

            // 4. 撤销删除 → 恢复原 SHA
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

            // 重复使用已消费的凭证返回 404
            const replayRes = await app.request('/api/branches/undo-delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ undoToken: delResult.undoToken })
            });
            assert.equal(replayRes.status, 404);

            // 5. 同名分支已存在时撤销返回 409（“分支仍存在，无需恢复”）且绝不覆盖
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

            // 6. 过期撤销记录读取时惰性清理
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

test('远程删除仅删实际 upstream，撤销仅恢复本地分支并给出原远程 SHA 与建议 git push 命令', async () => {
    const fx = await setupFixtureRepo();
    try {
        gitSync(fx.repoDir, ['checkout', '-b', 'local-alias']);
        await writeFile(path.join(fx.repoDir, 'r.txt'), '远程测试\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', '推送不同名上游']);
        const branchSha = gitSync(fx.repoDir, ['rev-parse', 'HEAD']);
        gitSync(fx.repoDir, ['push', '-u', 'origin', 'local-alias:remote-target']);
        gitSync(fx.repoDir, ['push', 'origin', 'local-alias:local-alias']);
        gitSync(fx.repoDir, ['checkout', 'main']);

        const { app, store } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        const delRes = await app.request('/api/branches/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ref: 'local-alias', force: true, deleteRemote: true })
        });
        assert.equal(delRes.status, 200);
        const delResult = await delRes.json() as BranchDeleteResult;
        assert.ok(delResult.deleted.includes('远程分支:origin/remote-target'));

        // bare remote 仅删 remote-target，绝不误删同名 local-alias
        const bareRefsAfterDelete = gitSync(fx.bareRemote, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.ok(!bareRefsAfterDelete.includes('remote-target'));
        assert.ok(bareRefsAfterDelete.includes('local-alias'));

        // 撤销：仅恢复本地分支，不自动 push，但返回原远程 SHA 和建议 git push 命令
        const undoRes = await app.request('/api/branches/undo-delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ undoToken: delResult.undoToken })
        });
        assert.equal(undoRes.status, 200);
        const undoBody = await undoRes.json() as BranchUndoDeleteResult;
        assert.equal(undoBody.restored, true);
        assert.equal(undoBody.ref, 'local-alias');
        assert.equal(undoBody.sha, branchSha);
        assert.equal(undoBody.remoteRef, 'origin/remote-target');
        assert.equal(undoBody.remoteSha, branchSha);
        assert.equal(undoBody.suggestedPushCommand, 'git push -u origin local-alias:remote-target');
        assert.ok(undoBody.note && undoBody.note.includes('不'));

        // 确认未自动推送到远端
        const bareRefsAfterUndo = gitSync(fx.bareRemote, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.ok(!bareRefsAfterUndo.includes('remote-target'));
    }
    finally {
        await fx.cleanup();
    }
});

test('8 步删除流程故障注入（②、⑤、⑥、⑦、⑧ 失败）：断言状态、本地分支存活、幂等重试与 pending 恢复', async () => {
    const fx = await setupFixtureRepo();
    try {
        const { pool } = createApp({ serverPort: 4950 });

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

        // --- 场景 A：第 ② 步（写 pending 撤销记录）失败 → 直接中止，什么都不删 ---
        const b2 = await createBranchWithFixtures('fail/step2', true);
        await assert.rejects(
            () => deleteBranch(fx.repoDir, { ref: 'fail/step2', deleteRemote: true }, {
                pool,
                hooks: {
                    writePendingUndo: async () => { throw new Error('磁盘只读'); }
                }
            }),
            (err: unknown) => {
                assert.ok(err instanceof HttpError);
                assert.equal(err.status, 500);
                assert.equal(err.details?.failedStep, 'write-undo-pending');
                assert.deepEqual(err.details?.completed, []);
                assert.match(String(err.details?.reason), /磁盘只读/);
                return true;
            }
        );
        // 什么都没被删
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/fail/step2']), b2.sha);
        assert.equal(await pathExists(b2.wt), true);
        assert.equal(await pathExists(b2.cacheDir), true);
        assert.ok(gitSync(fx.bareRemote, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').includes('fail/step2'));
        // 重试成功
        const retry2 = await deleteBranch(fx.repoDir, { ref: 'fail/step2', deleteRemote: true }, { pool });
        assert.equal(retry2.ref, 'fail/step2');

        // --- 场景 B：第 ⑤ 步（清缓存）失败 → worktree 已删、本地分支仍在，pending 撤销返回 409，重试幂等完成 ---
        const b5 = await createBranchWithFixtures('fail/step5', false);
        await assert.rejects(
            () => deleteBranch(fx.repoDir, { ref: 'fail/step5' }, {
                pool,
                hooks: {
                    removeCachePath: async () => { throw new Error('缓存目录被占用'); }
                }
            }),
            (err: unknown) => {
                assert.ok(err instanceof HttpError);
                assert.equal(err.details?.failedStep, 'clean-cache');
                assert.ok((err.details?.completed as string[]).includes(`worktree:${b5.slot}`));
                assert.match(String(err.details?.reason), /缓存目录被占用/);
                return true;
            }
        );
        assert.equal(await pathExists(b5.wt), false);
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/fail/step5']), b5.sha);

        // 此时 undo.json 里已有 pending 记录；因分支仍在，调用撤销返回 409“分支仍存在，无需恢复”
        const undoFile = path.join(fx.tempHome, 'projects', fx.hash, 'undo.json');
        const pendingRec5 = (JSON.parse(await readFile(undoFile, 'utf8')) as UndoDeleteRecord[]).find(r => r.ref === 'fail/step5');
        assert.equal(pendingRec5?.status, 'pending');
        await assert.rejects(
            () => undoBranchDelete(fx.repoDir, pendingRec5!.token, {}),
            (err: unknown) => err instanceof HttpError && err.status === 409 && /分支仍存在，无需恢复/.test(err.message)
        );
        // 直接重试同一个请求 → 幂等成功
        const retry5 = await deleteBranch(fx.repoDir, { ref: 'fail/step5' }, { pool });
        assert.equal(retry5.ref, 'fail/step5');
        assert.equal(await pathExists(b5.cacheDir), false);

        // --- 场景 C：第 ⑥ 步（删远程）失败 → 本地分支仍在，重试成功 ---
        const b6 = await createBranchWithFixtures('fail/step6', true);
        await assert.rejects(
            () => deleteBranch(fx.repoDir, { ref: 'fail/step6', deleteRemote: true }, {
                pool,
                hooks: {
                    deleteRemoteBranch: async () => { throw new Error('远端暂时不可达'); }
                }
            }),
            (err: unknown) => {
                assert.ok(err instanceof HttpError);
                assert.equal(err.details?.failedStep, 'delete-remote-branch');
                assert.match(String(err.details?.reason), /远端暂时不可达/);
                return true;
            }
        );
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/fail/step6']), b6.sha);
        const retry6 = await deleteBranch(fx.repoDir, { ref: 'fail/step6', deleteRemote: true }, { pool });
        assert.equal(retry6.ref, 'fail/step6');
        assert.ok(!gitSync(fx.bareRemote, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').includes('fail/step6'));

        // --- 场景 D：第 ⑦ 步（删本地分支，真实外部 worktree 阻断）失败 → 远程已删、本地仍在，解除后重试幂等且保留远程撤销提示 ---
        const b7 = await createBranchWithFixtures('fail/step7', true);
        const externalWt = path.join(fx.root, 'external-wt-7');
        gitSync(fx.repoDir, ['worktree', 'add', externalWt, 'fail/step7']);
        await assert.rejects(
            () => deleteBranch(fx.repoDir, { ref: 'fail/step7', deleteRemote: true }, { pool }),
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
        gitSync(fx.repoDir, ['worktree', 'remove', '--force', externalWt]);
        // 重试：worktree / cache / remote 均已清理，幂等完成并保留原远程 SHA 提示
        const retry7 = await deleteBranch(fx.repoDir, { ref: 'fail/step7', deleteRemote: true }, { pool });
        assert.equal(retry7.ref, 'fail/step7');
        const undo7 = await undoBranchDelete(fx.repoDir, retry7.undoToken, {});
        assert.equal(undo7.restored, true);
        assert.equal(undo7.remoteSha, b7.sha);
        assert.equal(undo7.suggestedPushCommand, 'git push -u origin fail/step7');

        // --- 场景 E：第 ⑧ 步（commitUndo 与 emit 均失败）→ 分支已删仍返回成功+警告，pending 凭证仍可成功恢复 ---
        const b8 = await createBranchWithFixtures('fail/step8', false);
        const res8 = await deleteBranch(fx.repoDir, { ref: 'fail/step8' }, {
            pool,
            onRepoMutated: async () => { throw new Error('模拟 SSE 推送异常'); },
            hooks: {
                commitUndo: async () => { throw new Error('模拟 commit 写盘失败'); }
            }
        });
        assert.equal(res8.ref, 'fail/step8');
        assert.ok(res8.undoToken.length > 0);
        assert.ok(res8.warnings && res8.warnings.length > 0);
        assert.ok(!gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').includes('fail/step8'));

        const pendingRec8 = (JSON.parse(await readFile(undoFile, 'utf8')) as UndoDeleteRecord[]).find(r => r.token === res8.undoToken);
        assert.equal(pendingRec8?.status, 'pending');

        const undo8 = await undoBranchDelete(fx.repoDir, res8.undoToken, {});
        assert.equal(undo8.restored, true);
        assert.equal(undo8.sha, b8.sha);
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/fail/step8']), b8.sha);
    }
    finally {
        await fx.cleanup();
    }
});

test('并发竞态：同时发起“启动预览”和“删除分支”，无死锁、无残留 worktree 且启动方收到明确中文错误', async () => {
    const fx = await setupFixtureRepo();
    try {
        const { pool } = createApp({ serverPort: 4950 });

        // 场景 1：删除分支先拿到锁，启动预览在锁外并发排队 → 锁释放后启动方在锁内重查 ref 发现分支已删，报中文错且不留 worktree
        gitSync(fx.repoDir, ['branch', 'feat/race-del-first', 'main']);
        const lockEntered = deferred();
        const releaseDelete = deferred();
        const slot1 = createHash('sha256').update('feat/race-del-first').digest('hex').slice(0, 16);
        const wt1Path = path.join(fx.tempHome, 'projects', fx.hash, 'worktrees', slot1);

        const delPromise1 = deleteBranch(fx.repoDir, { ref: 'feat/race-del-first' }, {
            pool,
            hooks: {
                onLockAcquired: async () => {
                    lockEntered.resolve();
                    await releaseDelete.promise;
                }
            }
        });
        await lockEntered.promise;

        const startPromise1 = pool.start(fx.repoDir, 'feat/race-del-first', { waitReady: true });
        // 给启动流程进入 withRepoLock 队列的机会后再放行删除
        await new Promise(r => setTimeout(r, 30));
        releaseDelete.resolve();

        const [delRes1, startRes1] = await Promise.all([delPromise1, startPromise1]);
        assert.equal(delRes1.ref, 'feat/race-del-first');
        assert.equal(startRes1.status, 'error');
        assert.match(startRes1.error || '', /不存在|已被删除|正在被删除/);
        assert.equal(await pathExists(wt1Path), false);
        assert.doesNotMatch(gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']), new RegExp(slot1));

        // 场景 2：启动预览先拿到锁并建好 worktree 进入慢启动，随后并发删除分支 → 删除终止启动并清理 worktree，无死锁无残留
        gitSync(fx.repoDir, ['branch', 'feat/race-start-first', 'main']);
        const slot2 = createHash('sha256').update('feat/race-start-first').digest('hex').slice(0, 16);
        const wt2Path = path.join(fx.tempHome, 'projects', fx.hash, 'worktrees', slot2);

        const startPromise2 = pool.start(fx.repoDir, 'feat/race-start-first', {
            waitReady: true,
            config: {
                // 不真正监听端口，仅保持启动中态以便并发删除命中
                devCommand: `${process.execPath} -e "setTimeout(() => {}, 15000)"`
            }
        });

        // 等预览进入 worktree 已创建阶段
        const deadline = Date.now() + 5000;
        while (!(await pathExists(wt2Path)) && Date.now() < deadline) {
            await new Promise(r => setTimeout(r, 25));
        }
        assert.equal(await pathExists(wt2Path), true);

        const delRes2 = await deleteBranch(fx.repoDir, { ref: 'feat/race-start-first' }, { pool });
        const startRes2 = await startPromise2;

        assert.equal(delRes2.ref, 'feat/race-start-first');
        assert.equal(startRes2.status, 'error');
        assert.match(startRes2.error || '', /正在被删除|已中止/);
        assert.equal(await pathExists(wt2Path), false);
        assert.doesNotMatch(gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']), new RegExp(slot2));
        assert.equal(pool.instances.has('feat/race-start-first'), false);

        await pool.stopAll();
    }
    finally {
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
