import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { discoverCompareTargets } from './routeFinder.js';

test('从设计师需求真实仓库中自动识别房间改动的免登录直达路由', async () => {
    const repo = '/Users/stephen/Documents/New project 2';
    try {
        await fs.access(path.join(repo, '.git'));
    }
    catch {
        return; // skip if repo not present on another machine
    }
    const res = await discoverCompareTargets(repo, 'aa287468eae1b032d383b022e873041cc0718dfa', 'codex/room-design-asset-delete-ui');
    assert.equal(res.recommendedRoute, '/design-review/room-workspace');
    assert.ok(res.targets.some(t => t.route === '/design-review/room-workspace' && t.noLogin));
});

test('从外贸站静态多页仓库中自动识别扣件子目录改动路由', async () => {
    const repo = '/Users/stephen/Documents/ChatGPT/外贸独立站/pinzhu-showrooms-collab';
    try {
        await fs.access(path.join(repo, '.git'));
    }
    catch {
        return;
    }
    const res = await discoverCompareTargets(
        repo,
        'main',
        'codex/buckle-catalog-filters',
        'python3 -m http.server {port} --bind 127.0.0.1 --directory pinzhu-dual-showroom/dist'
    );
    assert.ok(res.recommendedRoute.includes('buckle'), `expected buckle route, got ${res.recommendedRoute}`);
});
