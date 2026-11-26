import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { createApp } from '../app.js';
import { resolveRefToSha } from './tree.js';
test('仓库树读取带点号分支、工作区缩略图和最新摘要', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-app-'));
    const previous = process.env.BRANCH_LENS_HOME;
    process.env.BRANCH_LENS_HOME = path.join(root, 'home');
    const repo = path.join(root, 'repo');
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    try {
        git('init', '-b', 'main');
        git('config', 'user.email', 'test@example.com');
        git('config', 'user.name', '测试');
        await writeFile(path.join(repo, 'a.txt'), '初始');
        git('add', '.');
        git('commit', '-m', '初始');
        git('branch', 'release/v1.2');
        await writeFile(path.join(repo, 'a.txt'), '改动');
        const { app, store } = createApp({ serverPort: 4950 });
        const noRepo = await app.request('/api/repo/tree');
        assert.match((await noRepo.json() as {
            error: string;
        }).error, /尚未选择/);
        await store.select(repo);
        const hash = createHash('sha1').update(await realpath(repo)).digest('hex').slice(0, 12);
        for (const ref of ['release/v1.2', '__working__']) {
            const sha = await resolveRefToSha(repo, ref);
            const refHash = createHash('sha256').update(ref).digest('hex').slice(0, 8);
            const folder = `${ref.replace(/[^a-zA-Z0-9_-]/g, '_')}_${refHash}_${sha.startsWith('working-') ? sha : sha.slice(0, 7)}`;
            const snapshot = path.join(process.env.BRANCH_LENS_HOME!, 'snapshots', hash, folder);
            await mkdir(snapshot, { recursive: true });
            await writeFile(path.join(snapshot, 'thumbnail.png'), 'png');
            for (const [key, date, summary] of [['0000000000000000', '2024-01-01T00:00:00Z', '旧摘要'], ['1111111111111111', '2025-01-01T00:00:00Z', '新摘要']]) {
                const cache = path.join(process.env.BRANCH_LENS_HOME!, 'cache', hash, key);
                await mkdir(cache, { recursive: true });
                await writeFile(path.join(cache, 'result.json'), JSON.stringify({
                    targetRef: ref,
                    targetSha: sha,
                    createdAt: date,
                    summary
                }));
            }
            // Verify each ref before the cache fixtures are reused for the next ref.
            const response = await app.request('/api/repo/tree');
            const tree = await response.json() as {
                branches: {
                    ref: string;
                    thumbnailUrl: string;
                    aiSummary: string;
                }[];
            };
            const branch = tree.branches.find(item => item.ref === ref)!;
            assert.equal(branch.aiSummary, '新摘要');
            assert.ok(branch.thumbnailUrl);
            assert.equal((await app.request(branch.thumbnailUrl)).status, 200);
        }
    }
    finally {
        if (previous === undefined)
            delete process.env.BRANCH_LENS_HOME;
        else
            process.env.BRANCH_LENS_HOME = previous;
        await rm(root, { recursive: true, force: true });
    }
});
