import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { terminateProcessTree, probeProcessAlive } from './processTree.js';
import { installDeps } from '../runner/deps.js';

function isPidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return (error as NodeJS.ErrnoException).code !== 'ESRCH';
    }
}

test('terminateProcessTree（Windows 分支）：通过 execFile 参数数组调用 taskkill /pid <pid> /T /F', { timeout: 15000 }, async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    await terminateProcessTree(12345, {
        platform: 'win32',
        execFileFn: async (file, args) => {
            calls.push({ file, args });
        }
    });
    assert.deepEqual(calls, [{
        file: 'taskkill',
        args: ['/pid', '12345', '/T', '/F']
    }]);
});

test('terminateProcessTree（Unix 分支）：直接子进程退出后若进程组仍有存活进程，宽限期满后仍发送 SIGKILL', { timeout: 15000 }, async () => {
    const sent: Array<{ pid: number; signal: NodeJS.Signals | 0 }> = [];
    let killed = false;
    await terminateProcessTree(4321, {
        platform: 'darwin',
        graceMs: 40,
        pollIntervalMs: 15,
        initialSignal: 'SIGTERM',
        killFn: (pid, signal) => {
            sent.push({ pid, signal });
            if (signal === 'SIGKILL') {
                killed = true;
                return;
            }
            if (killed) {
                const err = new Error('ESRCH') as NodeJS.ErrnoException;
                err.code = 'ESRCH';
                throw err;
            }
        }
    });
    assert.equal(sent[0].pid, -4321);
    assert.equal(sent[0].signal, 'SIGTERM');
    assert.ok(sent.some(s => s.pid === -4321 && s.signal === 'SIGKILL'));
});

test('terminateProcessTree（Windows 原则 D）：仅接受退出码 128 或 tasklist 不含 PID，绝不匹配 not found 文案', { timeout: 15000 }, async () => {
    // 1. 退出码 128 → 确定证据，成功返回（无需再调用 tasklist）
    const calls128: Array<{ file: string; args: string[] }> = [];
    await terminateProcessTree(22222, {
        platform: 'win32',
        execFileFn: async (file, args) => {
            calls128.push({ file, args });
            throw Object.assign(new Error('exit 128'), { code: 128 });
        }
    });
    assert.equal(calls128.length, 1);

    // 2. 非 128 错误但 tasklist /FI "PID eq 33333" /NH 输出不含该 PID → 确定证据，成功返回
    const callsMissing: Array<{ file: string; args: string[] }> = [];
    await terminateProcessTree(33333, {
        platform: 'win32',
        execFileFn: async (file, args) => {
            callsMissing.push({ file, args });
            if (file === 'taskkill') {
                throw Object.assign(new Error('taskkill exited with 1'), { code: 1 });
            }
            return { stdout: 'INFO: No tasks are running which match the specified criteria.\r\n' };
        }
    });
    assert.deepEqual(callsMissing[1], {
        file: 'tasklist',
        args: ['/FI', 'PID eq 33333', '/NH']
    });

    // 3. 原则 D 关键用例：taskkill 抛出一般性的 "not found" 错误（退出码非 128），同时 tasklist 显示 PID 仍存在 → 必须抛出错误
    await assert.rejects(
        () => terminateProcessTree(44444, {
            platform: 'win32',
            execFileFn: async (file) => {
                if (file === 'taskkill') {
                    throw Object.assign(new Error('ERROR: The process "44444" not found.'), { code: 1 });
                }
                return { stdout: 'node.exe                     44444 Console                    1     20,000 K\r\n' };
            }
        }),
        /终止 Windows 进程树失败.*not found/
    );

    // 4. taskkill 失败且 tasklist 自身也失败（无法确认）→ 必须抛出错误
    await assert.rejects(
        () => terminateProcessTree(44445, {
            platform: 'win32',
            execFileFn: async (file) => {
                if (file === 'taskkill') {
                    throw Object.assign(new Error('ERROR: not found'), { code: 1 });
                }
                throw new Error('tasklist unavailable');
            }
        }),
        /终止 Windows 进程树失败/
    );

    // 5. probeProcessAlive 在 Windows/Unix 下的边界判定
    assert.equal(
        await probeProcessAlive(44444, {
            platform: 'win32',
            execFileFn: async () => ({ stdout: 'node.exe 44444 Console 1 10 K\r\n' })
        }),
        'alive'
    );
    assert.equal(
        await probeProcessAlive(44444, {
            platform: 'win32',
            execFileFn: async () => ({ stdout: 'INFO: No tasks are running.\r\n' })
        }),
        'exited'
    );
    assert.equal(
        await probeProcessAlive(44444, {
            platform: 'darwin',
            killFn: () => {
                throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
            }
        }),
        'unknown'
    );
    assert.equal(
        await probeProcessAlive(44444, {
            platform: 'darwin',
            killFn: () => {
                throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
            }
        }),
        'exited'
    );
});

test('terminateProcessTree（Unix EPERM 传播）：遇到非 ESRCH 错误立即抛出，不当成存活继续等待', { timeout: 15000 }, async () => {
    let calls = 0;
    const start = Date.now();
    await assert.rejects(
        () => terminateProcessTree(55555, {
            platform: 'darwin',
            graceMs: 5000,
            pollIntervalMs: 50,
            killFn: () => {
                calls++;
                const err = new Error('Operation not permitted') as NodeJS.ErrnoException;
                err.code = 'EPERM';
                throw err;
            }
        }),
        /EPERM/
    );
    assert.equal(calls, 1, '首次收到 EPERM 即应立刻抛出，不得继续轮询等待');
    assert.ok(Date.now() - start < 1000, '不应等待宽限期');
});

test('installDeps 取消（Unix）：孙进程忽略 SIGTERM 且关闭继承输出流时，宽限期后经 SIGKILL 彻底退出', { skip: process.platform === 'win32', timeout: 15000 }, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'branch-lens-proctree-'));
    const pidFile = path.join(root, 'grandchild.pid');
    let grandchildPid = 0;

    try {
        // 假安装命令：启动孙进程（忽略 SIGTERM + stdio 全部 ignore 脱离继承输出流）；
        // 直接父进程收到 SIGTERM 时立即退出（触发 direct child close），验证不会因直接子进程 close 而提前放过孙进程
        const grandchildCode = [
            `process.on('SIGTERM', () => {});`,
            `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
            `setInterval(() => {}, 1000);`
        ].join(' ');
        const parentCode = [
            `const { spawn } = require('node:child_process');`,
            `const gc = spawn(process.execPath, ['-e', ${JSON.stringify(grandchildCode)}], { stdio: 'ignore' });`,
            `console.log('GC_SPAWNED=' + gc.pid);`,
            `process.on('SIGTERM', () => process.exit(0));`,
            `setInterval(() => {}, 1000);`
        ].join(' ');
        const fakeCmd = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(parentCode)}`;

        const ac = new AbortController();
        let resolveSpawned!: (pid: number) => void;
        const spawnedPromise = new Promise<number>(r => { resolveSpawned = r; });

        const installPromise = installDeps(
            root,
            root,
            (line) => {
                if (line.includes('GC_SPAWNED=')) {
                    const parsed = Number(line.split('GC_SPAWNED=')[1].trim());
                    if (Number.isInteger(parsed) && parsed > 0) {
                        resolveSpawned(parsed);
                    }
                }
            },
            fakeCmd,
            { signal: ac.signal, terminateGraceMs: 250 }
        );

        grandchildPid = await spawnedPromise;
        // 确认孙进程已真正跑起来并写出了 PID 文件（且已注册 SIGTERM 忽略处理器）
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
            try {
                const raw = (await readFile(pidFile, 'utf8')).trim();
                if (Number(raw) === grandchildPid)
                    break;
            }
            catch {
            }
            await new Promise(r => setTimeout(r, 15));
        }
        assert.equal(isPidAlive(grandchildPid), true, '取消前孙进程应存活');

        // 发起取消；即便直接父进程早已退出，宽限期满后 SIGKILL 必须将忽略 SIGTERM 的孙进程杀掉
        ac.abort();
        await assert.rejects(installPromise, /依赖安装已取消/);

        assert.equal(isPidAlive(grandchildPid), false, '取消返回后孙进程必须已彻底退出（ESRCH）');
    }
    finally {
        if (grandchildPid > 0 && isPidAlive(grandchildPid)) {
            try {
                process.kill(grandchildPid, 'SIGKILL');
            }
            catch {
            }
        }
        await rm(root, { recursive: true, force: true });
    }
});

test('terminateProcessTree（macOS XNU 瞬时 EPERM 恢复与持续 EPERM 传播，BACKLOG B3）', { timeout: 15000 }, async () => {
    // 1. SIGINT 与 SIGKILL 成功表明拥有进程组权限，随后内核退出过渡期短暂返回 EPERM 再变为 ESRCH → 应安全等待并成功返回
    let step = 0;
    await terminateProcessTree(66666, {
        platform: 'darwin',
        initialSignal: 'SIGINT',
        graceMs: 30,
        pollIntervalMs: 10,
        killFn: (_pid, sig) => {
            step++;
            if (sig === 'SIGINT' || sig === 'SIGKILL') {
                return;
            }
            if (step <= 5) {
                const err = new Error('Operation not permitted') as NodeJS.ErrnoException;
                err.code = 'EPERM';
                throw err;
            }
            const esrch = new Error('No such process') as NodeJS.ErrnoException;
            esrch.code = 'ESRCH';
            throw esrch;
        }
    });
    assert.ok(step >= 6, '必须等待真实观察到 ESRCH 才返回成功，绝不将 EPERM 当成已退出');

    // 2. SIGKILL 之后一直持续返回 EPERM 且始终未观察到 ESRCH → 回收窗口结束后仍必须抛出 EPERM
    await assert.rejects(
        () => terminateProcessTree(66667, {
            platform: 'darwin',
            initialSignal: 'SIGINT',
            graceMs: 10,
            pollIntervalMs: 10,
            killFn: (_pid, sig) => {
                if (sig === 'SIGINT' || sig === 'SIGKILL') {
                    return;
                }
                const err = new Error('Operation not permitted') as NodeJS.ErrnoException;
                err.code = 'EPERM';
                throw err;
            }
        }),
        /EPERM/
    );
});
