import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { reportFixture } from '../test/reportFixture.js';
import { BRANCH_LENS_HOSTS } from '../types.js';
import { parseStartOptions } from './startOptions.js';

test('BL-QA-25 启动参数支持 --repo=<路径>，宿主校验与白名单一致', () => {
    const repo = path.join('a folder', 'with=equals');
    assert.deepEqual(parseStartOptions([`--repo=${repo}`, '--port=14950', '--no-open']), {
        repo, port: 14950, open: false
    });
    assert.equal(parseStartOptions(['--repo', repo]).repo, repo);
    assert.throws(() => parseStartOptions(['--repo=']), /--repo 需要仓库路径/);
    assert.throws(() => parseStartOptions([`--repo=${repo}`, 'another']), /只指定一个仓库路径/);
    for (const host of BRANCH_LENS_HOSTS) assert.equal(parseStartOptions([`--host=${host}`]).host, host);
    assert.throws(() => parseStartOptions(['--host=invalid']), new RegExp(BRANCH_LENS_HOSTS.join('、')));
});

test('BL-QA-25 report 与 chronicle 的帮助、缺失和未知子命令均不启动服务', async t => {
    const f = await reportFixture(t);
    const guard = 'import { Server } from "node:net"; Server.prototype.listen = () => { throw new Error("CLI 尝试监听端口"); };';
    const run = (...args: string[]) => {
        const result = spawnSync(process.execPath, [
            '--import', import.meta.resolve('tsx'), '--import', 'data:text/javascript,' + encodeURIComponent(guard),
            path.resolve('server/cli.ts'), ...args
        ], { cwd: f.repo, encoding: 'utf8', timeout: 10_000 });
        assert.ifError(result.error);
        assert.doesNotMatch(result.stderr, /CLI 尝试监听端口/);
        return result;
    };
    for (const subcommand of ['report', 'chronicle']) {
        const usage = new RegExp('用法：branch-lens ' + subcommand + ' submit');
        for (const args of [['--help'], ['-h'], ['submit', '--help'], ['unknown', '--help']]) {
            const help = run(subcommand, ...args);
            assert.equal(help.status, 0);
            assert.match(help.stdout, usage);
        }
        for (const args of [[], ['unknown']]) {
            const failure = run(subcommand, ...args);
            assert.equal(failure.status, 1);
            assert.match(failure.stderr, usage);
        }
    }
    const help = run('--help');
    assert.equal(help.status, 0);
    assert.ok(help.stdout.includes(BRANCH_LENS_HOSTS.join('、')));
    assert.match(help.stdout, /--repo=<路径>/);
});
