import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, access, rm, realpath } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createApp } from '../app.js';
import { prepareWorktree } from './worktree.js';
import { repoHash } from './tree.js';
import type { BusEvent } from '../events/bus.js';
import type { BranchDeletePlan, BranchDeleteResult, StaleBranchItem } from '../types.js';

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

test('delete-plan 纯只读、已合并分支删除与缓存/worktree 清理、撤销恢复及冲突 409', async () => {
    const fx = await setupFixtureRepo();
    try {
        // 1. 创建一个已合并分支 feature/merged 和一个保留分支 keep/other
        gitSync(fx.repoDir, ['checkout', '-b', 'feature/merged']);
        await writeFile(path.join(fx.repoDir, 'merged.txt'), '已合并改动\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', '已合并提交']);
        const mergedSha = gitSync(fx.repoDir, ['rev-parse', 'HEAD']);
        gitSync(fx.repoDir, ['checkout', 'main']);
        gitSync(fx.repoDir, ['merge', '--no-ff', 'feature/merged', '-m', '合并 feature/merged']);

        gitSync(fx.repoDir, ['branch', 'keep/other', 'main']);

        // 为 feature/merged 准备 BranchLens worktree 和三类缓存，同时为 keep/other 准备隔离缓存与同 SHA worktree
        const slot = createHash('sha256').update('feature/merged').digest('hex').slice(0, 16);
        const wtPath = await prepareWorktree(fx.repoDir, slot, mergedSha);
        const otherSlot = createHash('sha256').update('keep/other').digest('hex').slice(0, 16);
        const otherWtPath = await prepareWorktree(fx.repoDir, otherSlot, mergedSha);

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
            // 2. delete-plan 纯只读断言（调用前后 for-each-ref 与 worktree list 完全不变）
            const refsBefore = gitSync(fx.repoDir, ['for-each-ref']);
            const wtBefore = gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']);

            const planRes = await app.request(`/api/branches/${encodeURIComponent('feature/merged')}/delete-plan`);
            assert.equal(planRes.status, 200);
            const plan = await planRes.json() as BranchDeletePlan;
            assert.equal(plan.ref, 'feature/merged');
            assert.equal(plan.sha, mergedSha);
            assert.equal(plan.isMerged, true);
            assert.equal(plan.hasRemote, false);
            assert.equal(plan.runningInstance, false);
            assert.equal(plan.worktrees.length, 1);
            assert.equal(plan.cacheDirs.length, 3);

            assert.equal(gitSync(fx.repoDir, ['for-each-ref']), refsBefore);
            assert.equal(gitSync(fx.repoDir, ['worktree', 'list', '--porcelain']), wtBefore);

            // 3. 删除已合并分支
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
            assert.ok(delResult.deleted.some(d => d.includes('本地分支:feature/merged')));

            // 验证分支、worktree、目标缓存被清理，其他分支缓存完好，且无残留 .tmp 文件
            const localBranches = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
            assert.ok(!localBranches.includes('feature/merged'));
            assert.equal(await pathExists(wtPath), false);
            assert.equal(await pathExists(otherWtPath), true);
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

            // 4. 撤销删除 → 恢复到本地分支原 SHA
            const eventsCountBeforeUndo = events.length;
            const undoRes = await app.request('/api/branches/undo-delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ undoToken: delResult.undoToken })
            });
            assert.equal(undoRes.status, 200);
            const undoBody = await undoRes.json() as { ref: string; sha: string; restored: boolean };
            assert.equal(undoBody.ref, 'feature/merged');
            assert.equal(undoBody.sha, mergedSha);
            assert.equal(undoBody.restored, true);
            assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/feature/merged']), mergedSha);
            assert.ok(events.slice(eventsCountBeforeUndo).some(e => e.type === 'repo:update'));

            // 已消费的凭证不可重复使用
            const replayRes = await app.request('/api/branches/undo-delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ undoToken: delResult.undoToken })
            });
            assert.equal(replayRes.status, 404);

            // 5. 同名分支已存在时撤销返回 409 且绝不覆盖
            const delAgainRes = await app.request('/api/branches/delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ ref: 'feature/merged' })
            });
            assert.equal(delAgainRes.status, 200);
            const delAgain = await delAgainRes.json() as BranchDeleteResult;

            const mainSha = gitSync(fx.repoDir, ['rev-parse', 'refs/heads/main']);
            assert.notEqual(mainSha, mergedSha);
            gitSync(fx.repoDir, ['branch', 'feature/merged', 'main']);

            const conflictUndoRes = await app.request('/api/branches/undo-delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ undoToken: delAgain.undoToken })
            });
            assert.equal(conflictUndoRes.status, 409);
            assert.match((await conflictUndoRes.json() as { error: string }).error, /已存在/);
            // 原分支指针未被覆盖
            assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/feature/merged']), mainSha);

            // 6. 过期撤销记录读取时惰性清理
            const undoFile = path.join(projectDir, 'undo.json');
            await writeFile(undoFile, JSON.stringify([
                {
                    token: 'expired-token-1',
                    ref: 'feature/old',
                    sha: mergedSha,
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
            const afterPrune = JSON.parse(await readFile(undoFile, 'utf8')) as unknown[];
            assert.deepEqual(afterPrune, []);
        }
        finally {
            unsub();
        }
    }
    finally {
        await fx.cleanup();
    }
});

test('未合并分支拦截(409)与强制删除、禁止删除主干/当前分支/__working__及非法 ref', async () => {
    const fx = await setupFixtureRepo();
    try {
        gitSync(fx.repoDir, ['checkout', '-b', 'feat/unmerged']);
        await writeFile(path.join(fx.repoDir, 'wip.txt'), '未合并工作\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', '未合并提交']);
        const unmergedSha = gitSync(fx.repoDir, ['rev-parse', 'HEAD']);

        // 切到一个独立工作分支，验证禁止删除 currentBranch 与 baseBranch
        gitSync(fx.repoDir, ['checkout', '-b', 'feat/current', 'main']);

        const { app, store } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        // 禁止删除 baseBranch / currentBranch / __working__ / 非法 ref
        for (const forbidden of ['main', 'feat/current', '__working__', '-flag', 'bad..ref', 'bad@{1}']) {
            const planRes = await app.request(`/api/branches/${encodeURIComponent(forbidden)}/delete-plan`);
            assert.equal(planRes.status, 400, `delete-plan 应拒绝 ${forbidden}`);
            const delRes = await app.request('/api/branches/delete', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ ref: forbidden, force: true })
            });
            assert.equal(delRes.status, 400, `delete 应拒绝 ${forbidden}`);
        }

        // 不存在的分支返回 404
        const missingRes = await app.request('/api/branches/does-not-exist/delete-plan');
        assert.equal(missingRes.status, 404);

        // 未合并分支在 force=false 时返回 409，分支与缓存均不受破坏
        const slot = createHash('sha256').update('feat/unmerged').digest('hex').slice(0, 16);
        const wtPath = await prepareWorktree(fx.repoDir, slot, unmergedSha);

        const planRes = await app.request(`/api/branches/${encodeURIComponent('feat/unmerged')}/delete-plan`);
        assert.equal(planRes.status, 200);
        const plan = await planRes.json() as BranchDeletePlan;
        assert.equal(plan.isMerged, false);
        assert.ok(plan.warnings.some(w => /尚未合并/.test(w)));

        const rejectRes = await app.request('/api/branches/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ref: 'feat/unmerged', force: false })
        });
        assert.equal(rejectRes.status, 409);
        assert.match((await rejectRes.json() as { error: string }).error, /尚未合并/);
        assert.equal(gitSync(fx.repoDir, ['rev-parse', 'refs/heads/feat/unmerged']), unmergedSha);
        assert.equal(await pathExists(wtPath), true);

        // force=true 强制删除成功
        const forceRes = await app.request('/api/branches/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ref: 'feat/unmerged', force: true })
        });
        assert.equal(forceRes.status, 200);
        assert.equal(await pathExists(wtPath), false);
        const heads = gitSync(fx.repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.ok(!heads.includes('feat/unmerged'));
    }
    finally {
        await fx.cleanup();
    }
});

test('远程删除仅删除实际追踪的 upstream（本地裸远程，绝不拼接用户输入）', async () => {
    const fx = await setupFixtureRepo();
    try {
        // 本地分支名（local-alias）与远端追踪分支名（remote-target）刻意不同
        gitSync(fx.repoDir, ['checkout', '-b', 'local-alias']);
        await writeFile(path.join(fx.repoDir, 'r.txt'), '远程测试\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', '推送不同名上游']);
        gitSync(fx.repoDir, ['push', '-u', 'origin', 'local-alias:remote-target']);

        // 再建一个远端同名分支，确保 deleteRemote 不会按用户输入 ref 误删
        gitSync(fx.repoDir, ['push', 'origin', 'local-alias:local-alias']);
        gitSync(fx.repoDir, ['checkout', 'main']);

        const { app, store } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        const planRes = await app.request('/api/branches/local-alias/delete-plan');
        assert.equal(planRes.status, 200);
        const plan = await planRes.json() as BranchDeletePlan;
        assert.equal(plan.hasRemote, true);
        assert.equal(plan.remoteRef, 'origin/remote-target');

        const delRes = await app.request('/api/branches/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ref: 'local-alias', force: true, deleteRemote: true })
        });
        assert.equal(delRes.status, 200);
        const delResult = await delRes.json() as BranchDeleteResult;
        assert.ok(delResult.deleted.includes('远程分支:origin/remote-target'));

        // 验证 bare remote 上仅实际 upstream（remote-target）被删除，未按用户输入误删 local-alias
        const bareRefs = gitSync(fx.bareRemote, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n');
        assert.ok(!bareRefs.includes('remote-target'));
        assert.ok(bareRefs.includes('local-alias'));
    }
    finally {
        await fx.cleanup();
    }
});

test('删除中途失败返回已完成步骤与中文原因，清理阻碍后重试保持幂等', async () => {
    const fx = await setupFixtureRepo();
    try {
        gitSync(fx.repoDir, ['checkout', '-b', 'feat/partial']);
        await writeFile(path.join(fx.repoDir, 'p.txt'), '中途失败测试\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', 'partial']);
        const sha = gitSync(fx.repoDir, ['rev-parse', 'HEAD']);
        gitSync(fx.repoDir, ['checkout', 'main']);
        gitSync(fx.repoDir, ['merge', '--no-ff', 'feat/partial', '-m', '合并 partial']);

        // 创建 BranchLens 内部 worktree + 一个外部 worktree（检出 feat/partial 以阻断 git branch -d）
        const slot = createHash('sha256').update('feat/partial').digest('hex').slice(0, 16);
        const blWt = await prepareWorktree(fx.repoDir, slot, sha);
        const externalWt = path.join(fx.root, 'external-wt');
        gitSync(fx.repoDir, ['worktree', 'add', externalWt, 'feat/partial']);

        const { app, store } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        // 第一次删除：BranchLens worktree 被移除，但 git branch -d 因外部 worktree 失败
        const firstRes = await app.request('/api/branches/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ref: 'feat/partial' })
        });
        assert.equal(firstRes.status, 500);
        const firstBody = await firstRes.json() as { error: string; completed: string[]; failedStep: string };
        assert.match(firstBody.error, /删除本地分支「feat\/partial」失败/);
        assert.equal(firstBody.failedStep, 'delete-local-branch');
        assert.ok(firstBody.completed.includes(`worktree:${slot}`));
        assert.equal(await pathExists(blWt), false);
        assert.equal(await pathExists(externalWt), true);

        // 解除外部 worktree 占用后，再次重试应幂等成功
        gitSync(fx.repoDir, ['worktree', 'remove', '--force', externalWt]);
        const retryRes = await app.request('/api/branches/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ref: 'feat/partial' })
        });
        assert.equal(retryRes.status, 200);
        const retryBody = await retryRes.json() as BranchDeleteResult;
        assert.equal(retryBody.ref, 'feat/partial');
        assert.ok(retryBody.deleted.includes('本地分支:feat/partial'));
    }
    finally {
        await fx.cleanup();
    }
});

test('GET /api/branches/stale：按阈值识别已合并、严重落后主干与长期未更新分支，排除主干与当前分支', async () => {
    const fx = await setupFixtureRepo();
    try {
        // 1. 已合并分支
        gitSync(fx.repoDir, ['checkout', '-b', 'stale/merged']);
        await writeFile(path.join(fx.repoDir, 'm.txt'), 'm\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', 'merged']);
        gitSync(fx.repoDir, ['checkout', 'main']);
        gitSync(fx.repoDir, ['merge', '--no-ff', 'stale/merged', '-m', '合并 stale/merged']);

        // 2. 严重落后主干分支（从旧 main 分叉，随后 main 前进 3 个提交）
        gitSync(fx.repoDir, ['checkout', '-b', 'stale/behind']);
        await writeFile(path.join(fx.repoDir, 'b.txt'), 'b\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', 'behind branch']);

        // main 前进 3 个提交
        gitSync(fx.repoDir, ['checkout', 'main']);
        for (let i = 1; i <= 3; i++) {
            await writeFile(path.join(fx.repoDir, `main-${i}.txt`), `step ${i}\n`);
            gitSync(fx.repoDir, ['add', '.']);
            gitSync(fx.repoDir, ['commit', '-m', `main 前进 ${i}`]);
        }

        // 3. 长期未更新分支（提交日期为 45 天前，但不落后于 main 阈值）
        const oldDate = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
        gitSync(fx.repoDir, ['checkout', '-b', 'stale/old', 'main']);
        await writeFile(path.join(fx.repoDir, 'old.txt'), 'old\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', 'old branch'], {
            GIT_AUTHOR_DATE: oldDate,
            GIT_COMMITTER_DATE: oldDate
        });

        // 4. 活跃未合并分支（不应出现在 stale 列表中）
        gitSync(fx.repoDir, ['checkout', '-b', 'fresh/active', 'main']);
        await writeFile(path.join(fx.repoDir, 'fresh.txt'), 'fresh\n');
        gitSync(fx.repoDir, ['add', '.']);
        gitSync(fx.repoDir, ['commit', '-m', 'fresh work']);

        gitSync(fx.repoDir, ['checkout', 'main']);

        const { app, store } = createApp({ serverPort: 4950 });
        await store.select(fx.repoDir);

        // 自定义阈值 days=30&behind=3
        const res = await app.request('/api/branches/stale?days=30&behind=3');
        assert.equal(res.status, 200);
        const items = await res.json() as StaleBranchItem[];
        const byRef = new Map(items.map(i => [i.ref, i]));

        assert.equal(byRef.get('stale/merged')?.reason, '已合并');
        assert.equal(byRef.get('stale/behind')?.reason, '严重落后主干');
        assert.equal(byRef.get('stale/old')?.reason, '长期未更新');
        assert.equal(byRef.has('fresh/active'), false);
        assert.equal(byRef.has('main'), false);

        // 默认阈值（days=30, behind=50）下 stale/behind 不满足 behind>=50，仅 merged 与 old 上榜
        const defaultRes = await app.request('/api/branches/stale');
        assert.equal(defaultRes.status, 200);
        const defaultItems = await defaultRes.json() as StaleBranchItem[];
        assert.equal(defaultItems.some(i => i.ref === 'stale/merged'), true);
        assert.equal(defaultItems.some(i => i.ref === 'stale/old'), true);
        assert.equal(defaultItems.some(i => i.ref === 'stale/behind'), false);

        // 非法阈值参数返回 400
        assert.equal((await app.request('/api/branches/stale?days=0')).status, 400);
        assert.equal((await app.request('/api/branches/stale?behind=1.5')).status, 400);
    }
    finally {
        await fx.cleanup();
    }
});
