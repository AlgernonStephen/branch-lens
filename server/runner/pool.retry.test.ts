import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { InstancePool, findFreePort, isUpstreamAddrInUseLine } from './pool.js';

const TEST_TIMEOUT_MS = 40_000;

async function setupTinyRepo(root: string, serverScriptName = 'dev-server.mjs', serverScriptBody: string) {
    const repo = path.join(root, 'repo');
    await mkdir(repo, { recursive: true });
    execFileSync('git', ['-C', repo, 'init', '-b', 'main']);
    execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
    execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test']);
    await writeFile(path.join(repo, 'package.json'), JSON.stringify({ name: 'pool-retry-fixture', private: true }));
    await writeFile(path.join(repo, serverScriptName), serverScriptBody);
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', ['-C', repo, 'commit', '-m', 'init']);
    execFileSync('git', ['-C', repo, 'branch', 'feat-b', 'main']);
    return repo;
}

const SIMPLE_HTTP_SERVER = `
import http from 'node:http';
const port = Number(process.env.PORT);
const srv = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('ok:' + port);
});
srv.on('error', (err) => {
  console.error('server error:', err.code || err.message);
  process.exit(1);
});
srv.listen(port, '127.0.0.1', () => {
  console.log('listening on', port);
});
process.on('SIGTERM', () => {
  srv.closeAllConnections?.();
  srv.close(() => process.exit(0));
});
`;

test('InstancePool 并发双实例原子端口预留：相同候选端口绝不共享，停止其一不误删另一实例预留', { timeout: TEST_TIMEOUT_MS }, async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'bl-pool-atomic-'));
    const prevHome = process.env.BRANCH_LENS_HOME;
    process.env.BRANCH_LENS_HOME = path.join(tmp, 'home');

    const portA = await findFreePort(new Set());
    const portB = await findFreePort(new Set([portA]));
    let callCount = 0;

    // 模拟两个并发实例基于旧快照拿到同一个候选 portA，第三次才拿到 portB
    const racingAllocator = async (exclude: Set<number>) => {
        callCount++;
        if (callCount <= 2) {
            await new Promise(r => setTimeout(r, 20));
            return portA;
        }
        if (!exclude.has(portB)) return portB;
        return findFreePort(exclude);
    };

    const pool = new InstancePool(undefined, ['http://127.0.0.1:4950'], undefined, racingAllocator);
    try {
        const repo = await setupTinyRepo(tmp, 'srv.mjs', SIMPLE_HTTP_SERVER);
        const cfg = { devCommand: 'node srv.mjs' };

        const [instA, instB] = await Promise.all([
            pool.start(repo, 'main', { waitReady: true, config: cfg }),
            pool.start(repo, 'feat-b', { waitReady: true, config: cfg })
        ]);

        assert.equal(instA.status, 'ready');
        assert.equal(instB.status, 'ready');
        assert.notEqual(instA.upstreamPort, instB.upstreamPort, '并发实例绝不能分配到同一上游端口');
        assert.equal(pool.reservedCount, 2);

        // 停止 instA 后，instB 的端口预留必须保持完好
        await pool.stop('main');
        assert.equal(pool.reservedCount, 1);
        assert.equal(instA.upstreamPort, null);
        assert.equal(instA.previewUrl, null);
        assert.ok(instB.upstreamPort);

        await pool.dispose();
        assert.equal(pool.reservedCount, 0);
        assert.equal(pool.proxyCount, 0);
    }
    finally {
        await pool.dispose().catch(() => {});
        if (prevHome === undefined) delete process.env.BRANCH_LENS_HOME;
        else process.env.BRANCH_LENS_HOME = prevHome;
        await rm(tmp, { recursive: true, force: true });
    }
});

test('InstancePool 外部 HTTP 抢占端口防假 ready：外部先返回 200、子进程延迟 420ms 报 EADDRINUSE 退出时不发假 ready 且换口重试至 ready', { timeout: TEST_TIMEOUT_MS }, async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'bl-pool-hijack-'));
    const prevHome = process.env.BRANCH_LENS_HOME;
    process.env.BRANCH_LENS_HOME = path.join(tmp, 'home');

    const port1 = await findFreePort(new Set());
    const port2 = await findFreePort(new Set([port1]));
    let allocSeq = 0;

    const rogueServer = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('rogue-server');
    });
    let rogueListening = false;

    const delayedBindServer = `
import http from 'node:http';
const port = Number(process.env.PORT);
// 故意延迟 420ms（超过稳定窗口）再绑定，验证基于进程组归属检查绝不向外部抢占 HTTP 服务误报 ready
setTimeout(() => {
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('real-preview:' + port);
  });
  srv.on('error', (err) => {
    console.error('listen failed EADDRINUSE 127.0.0.1:' + port, err.code || err.message);
    process.exit(1);
  });
  srv.listen(port, '127.0.0.1', () => {
    console.log('real server ready on', port);
  });
  process.on('SIGTERM', () => {
    srv.closeAllConnections?.();
    srv.close(() => process.exit(0));
  });
}, 420);
`;

    let sawFalseReadyOnPort1 = false;
    const pool = new InstancePool(undefined, ['http://127.0.0.1:4950'], undefined, async (exclude) => {
        allocSeq++;
        if (allocSeq === 1) return port1;
        if (allocSeq === 2) return port2;
        return findFreePort(exclude);
    });

    // 在 probePortBindable(port1) 通过后、刚进入 starting 瞬间由外部服务抢占 port1，并断言绝不在 port1 触发 ready
    pool.on('instance:update', (inst) => {
        if (inst.status === 'starting' && inst.upstreamPort === port1 && !rogueListening) {
            rogueListening = true;
            rogueServer.listen(port1, '127.0.0.1');
        }
        if (inst.status === 'ready' && inst.upstreamPort === port1) {
            sawFalseReadyOnPort1 = true;
        }
    });

    try {
        const repo = await setupTinyRepo(tmp, 'delayed.mjs', delayedBindServer);
        const inst = await pool.start(repo, 'main', {
            waitReady: true,
            config: { devCommand: 'node delayed.mjs' }
        });

        assert.equal(sawFalseReadyOnPort1, false, '外部占口服务先返回 200 时绝不能在 port1 上发布错误 ready');
        assert.equal(inst.status, 'ready', '外部抢占端口后应检测到子进程 EADDRINUSE 并换口重试成功');
        assert.equal(inst.upstreamPort, port2, '最终应切换到空闲端口 port2');
        assert.ok(inst.previewUrl);

        const body = await (await fetch(inst.previewUrl!)).text();
        assert.equal(body, `real-preview:${port2}`, '预览代理必须指向真实子进程而非外部抢占服务');
    }
    finally {
        await pool.dispose().catch(() => {});
        if (rogueListening) {
            await new Promise<void>(r => rogueServer.close(() => r()));
        }
        if (prevHome === undefined) delete process.env.BRANCH_LENS_HOME;
        else process.env.BRANCH_LENS_HOME = prevHome;
        await rm(tmp, { recursive: true, force: true });
    }
});

test('InstancePool 连续 5 次 EADDRINUSE 耗尽后归零全部代理、预留与 previewUrl，且不泄漏监听器', { timeout: TEST_TIMEOUT_MS }, async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'bl-pool-exhaust-'));
    const prevHome = process.env.BRANCH_LENS_HOME;
    process.env.BRANCH_LENS_HOME = path.join(tmp, 'home');

    const alwaysConflictScript = `
console.error('Error: listen EADDRINUSE: address already in use 127.0.0.1:' + process.env.PORT);
process.exit(1);
`;

    const seenProxyPorts: number[] = [];
    const baselineExitListeners = process.listenerCount('exit');
    const pool = new InstancePool(undefined, ['http://127.0.0.1:4950']);
    pool.on('instance:update', (inst) => {
        if (inst.proxyPort) seenProxyPorts.push(inst.proxyPort);
    });

    try {
        const repo = await setupTinyRepo(tmp, 'fail5.mjs', alwaysConflictScript);
        const inst = await pool.start(repo, 'main', {
            waitReady: true,
            config: { devCommand: 'node fail5.mjs' }
        });

        assert.equal(inst.status, 'error');
        assert.match(inst.error || '', /EADDRINUSE/);
        assert.equal(pool.reservedCount, 0, '5 次重试失败后 reserved 必须归零');
        assert.equal(pool.proxyCount, 0, '5 次重试失败后 proxies 必须归零');
        assert.equal(inst.upstreamPort, null);
        assert.equal(inst.proxyPort, null);
        assert.equal(inst.previewUrl, null);
        assert.ok(seenProxyPorts.length >= 5, '应完整执行 5 次端口重试');

        // 验证最后一次创建的 proxy 已被关闭（连接必报 ECONNREFUSED）
        const lastProxyPort = seenProxyPorts[seenProxyPorts.length - 1];
        const stillListening = await new Promise<boolean>(resolve => {
            const s = net.connect(lastProxyPort, '127.0.0.1');
            s.once('connect', () => {
                s.destroy();
                resolve(true);
            });
            s.once('error', () => resolve(false));
        });
        assert.equal(stillListening, false, '失败后对应代理端口必须已彻底关闭');

        // 批量创建并销毁多个 InstancePool 不泄漏 process.exit 监听
        const extras = Array.from({ length: 12 }, () => new InstancePool());
        for (const p of extras) await p.dispose();
        await pool.dispose();
        assert.equal(process.listenerCount('exit'), baselineExitListeners, 'dispose 后 process.exit 监听数必须回到基线');
    }
    finally {
        await pool.dispose().catch(() => {});
        if (prevHome === undefined) delete process.env.BRANCH_LENS_HOME;
        else process.env.BRANCH_LENS_HOME = prevHome;
        await rm(tmp, { recursive: true, force: true });
    }
});

test('InstancePool 孙进程持有管道不挂起，且终止失败时停止重试、归零资源并保留旧 pgid', { timeout: TEST_TIMEOUT_MS }, async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'bl-pool-grandchild-'));
    const prevHome = process.env.BRANCH_LENS_HOME;
    process.env.BRANCH_LENS_HOME = path.join(tmp, 'home');

    const pidMarkerA = path.join(tmp, 'gc-a.pid');
    const pidMarkerB = path.join(tmp, 'gc-b.pid');
    const attemptMarker = path.join(tmp, 'attempt-count.txt');

    // 场景 A：第 1 次启动时派生持有继承 stdio 管道的孙进程后立即报 EADDRINUSE 退出；第 2 次正常监听
    const grandchildRetryScript = `
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
const port = Number(process.env.PORT);
const countFile = ${JSON.stringify(attemptMarker)};
const prev = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, 'utf8')) : 0;
const cur = prev + 1;
fs.writeFileSync(countFile, String(cur));
if (cur === 1) {
  // 孙进程继承 stdout/stderr 管道（若未先终止进程组，exitDone 会挂起 60 秒）
  const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
  fs.writeFileSync(${JSON.stringify(pidMarkerA)}, String(gc.pid));
  console.error('Error: listen EADDRINUSE on ' + port);
  process.exit(1);
}
const srv = http.createServer((_req, res) => {
  res.writeHead(200);
  res.end('recovered:' + port);
});
srv.listen(port, '127.0.0.1', () => console.log('ready on', port));
process.on('SIGTERM', () => {
  srv.closeAllConnections?.();
  srv.close(() => process.exit(0));
});
`;

    // 场景 B：同样派生孙进程并报 EADDRINUSE，但注入终止失败（EPERM）
    const failTermScript = `
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
fs.writeFileSync(${JSON.stringify(pidMarkerB)}, String(gc.pid));
console.error('Error: listen EADDRINUSE on ' + process.env.PORT);
process.exit(1);
`;

    const poolA = new InstancePool(undefined, ['http://127.0.0.1:4950']);
    let spawnCountB = 0;
    const poolB = new InstancePool(
        undefined,
        ['http://127.0.0.1:4950'],
        {
            graceMs: 100,
            killFn: (_pid, sig) => {
                if (sig === 0) return; // 仍存活
                const err = new Error('simulated EPERM') as NodeJS.ErrnoException;
                err.code = 'EPERM';
                throw err;
            }
        },
        async (exclude) => {
            spawnCountB++;
            return findFreePort(exclude);
        }
    );

    let leakedGcPidB: number | null = null;
    try {
        const repoA = await setupTinyRepo(path.join(tmp, 'case-a'), 'gc.mjs', grandchildRetryScript);
        const startedAt = Date.now();
        const instA = await poolA.start(repoA, 'main', {
            waitReady: true,
            config: { devCommand: 'node gc.mjs' }
        });
        const elapsedMs = Date.now() - startedAt;
        assert.equal(instA.status, 'ready', '先终止进程组后应能立即释放管道并重试成功');
        assert.ok(elapsedMs < 15_000, `不应被孙进程持有管道挂起（耗时 ${elapsedMs}ms）`);
        const gcPidA = Number((await readFile(pidMarkerA, 'utf8')).trim());
        assert.throws(() => process.kill(gcPidA, 0), /ESRCH/, '第 1 次尝试的孙进程必须已被终止');
        await poolA.dispose();

        // 场景 B：terminateProcessTree 抛 EPERM 时绝不吞错、停止重试、归零资源并保留旧 pgid
        const repoB = await setupTinyRepo(path.join(tmp, 'case-b'), 'fail-term.mjs', failTermScript);
        const instB = await poolB.start(repoB, 'main', {
            waitReady: true,
            config: { devCommand: 'node fail-term.mjs' }
        });
        leakedGcPidB = Number((await readFile(pidMarkerB, 'utf8')).trim());

        assert.equal(instB.status, 'error');
        assert.equal(spawnCountB, 1, '终止失败时必须立即停止重试，不得启动第 2 次尝试覆盖旧 pgid');
        assert.equal(poolB.hasPendingGroup('main'), true, '终止失败时必须保留 pendingGroups 中的旧 pgid');
        assert.ok(poolB.getPendingGroupPgid('main'), '旧 pgid 必须保持非空');
        assert.equal(poolB.proxyCount, 0, '终止失败后必须关闭并清理代理');
        assert.equal(poolB.reservedCount, 0, '终止失败后必须释放端口预留');
        assert.equal(instB.previewUrl, null);
        assert.equal(instB.upstreamPort, null);
        assert.equal(instB.proxyPort, null);
    }
    finally {
        await poolA.dispose().catch(() => {});
        const pgidB = poolB.getPendingGroupPgid('main');
        if (pgidB) {
            try { process.kill(-pgidB, 'SIGKILL'); } catch {}
        }
        if (leakedGcPidB) {
            try { process.kill(leakedGcPidB, 'SIGKILL'); } catch {}
        }
        if (prevHome === undefined) delete process.env.BRANCH_LENS_HOME;
        else process.env.BRANCH_LENS_HOME = prevHome;
        await rm(tmp, { recursive: true, force: true });
    }
});

test('InstancePool 独立 HMR 端口报错不误杀预览，且停止实例 A 时仍在准备中的实例 B 不丢失退出监听', { timeout: TEST_TIMEOUT_MS }, async () => {
    // 1. 端口行匹配纯函数验证
    assert.equal(isUpstreamAddrInUseLine('Error: Port 24678 is already in use', 4411), false);
    assert.equal(isUpstreamAddrInUseLine('Error: listen EADDRINUSE: address already in use 127.0.0.1:24678', 4411), false);
    assert.equal(isUpstreamAddrInUseLine('Error: Port 4411 is already in use', 4411), true);
    assert.equal(isUpstreamAddrInUseLine('Error: listen EADDRINUSE: address already in use 127.0.0.1:4411', 4411), true);
    assert.equal(isUpstreamAddrInUseLine('Error: listen EADDRINUSE', 4411), true);

    const tmp = await mkdtemp(path.join(os.tmpdir(), 'bl-pool-hmr-exit-'));
    const prevHome = process.env.BRANCH_LENS_HOME;
    process.env.BRANCH_LENS_HOME = path.join(tmp, 'home');

    // 打印无关 HMR 端口（24678）占用警告，但自身正常监听分配的 upstream 端口
    const hmrWarnServer = `
import http from 'node:http';
const port = Number(process.env.PORT);
console.error('WebSocket HMR warning: Port 24678 is already in use, retrying HMR only');
const srv = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('hmr-ok:' + port);
});
srv.listen(port, '127.0.0.1', () => console.log('preview listening on', port));
process.on('SIGTERM', () => {
  srv.closeAllConnections?.();
  srv.close(() => process.exit(0));
});
`;

    let allocCalls = 0;
    const pool = new InstancePool(undefined, ['http://127.0.0.1:4950'], undefined, async (exclude) => {
        allocCalls++;
        return findFreePort(exclude);
    });

    try {
        const repo = await setupTinyRepo(tmp, 'hmr.mjs', hmrWarnServer);
        const cfg = { devCommand: 'node hmr.mjs' };

        // (a) 独立 HMR 端口报错绝不能导致 upstream 被误判 EADDRINUSE 重试
        const instA = await pool.start(repo, 'main', { waitReady: true, config: cfg });
        assert.equal(instA.status, 'ready');
        assert.equal(allocCalls, 1, '无关 HMR 端口报错不应触发端口重试');
        assert.equal(pool.hasExitListener, true);

        // (b) 启动实例 B 并将其暂停在 preparing 阶段（onBeforeLockAcquire），随后停止实例 A：
        //     由于 B 仍在 pending 启动全周期内，process.once('exit') 监听绝不能提前卸载
        let releaseB!: () => void;
        let bEnteredHook!: () => void;
        const bEnteredPromise = new Promise<void>(r => {
            bEnteredHook = r;
        });
        const bGate = new Promise<void>(r => {
            releaseB = r;
        });

        const startBPromise = pool.start(repo, 'feat-b', {
            waitReady: true,
            config: cfg,
            hooks: {
                onBeforeLockAcquire: async () => {
                    bEnteredHook();
                    await bGate;
                }
            }
        });
        await bEnteredPromise;

        await pool.stop('main');
        assert.equal(pool.hasExitListener, true, '停止 A 时 B 仍在 preparing，退出监听器绝不能提前卸载');

        releaseB();
        const instB = await startBPromise;
        assert.equal(instB.status, 'ready');
        assert.equal(pool.hasExitListener, true);

        await pool.stop('feat-b');
        assert.equal(pool.hasExitListener, false, '全部实例与启动任务均空闲后应干净卸载退出监听');
    }
    finally {
        await pool.dispose().catch(() => {});
        if (prevHome === undefined) delete process.env.BRANCH_LENS_HOME;
        else process.env.BRANCH_LENS_HOME = prevHome;
        await rm(tmp, { recursive: true, force: true });
    }
});
