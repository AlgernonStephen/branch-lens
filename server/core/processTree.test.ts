import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { terminateProcessTree } from './processTree.js';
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

test('terminateProcessTree（Windows 错误传播）：128 或 tasklist 确认已退出视为成功，其他失败一律抛出', { timeout: 15000 }, async () => {
    // 1. 退出码 128（进程不存在）→ 成功返回
    await terminateProcessTree(22222, {
        platform: 'win32',
        execFileFn: async () => {
            throw Object.assign(new Error('ERROR: The process "22222" not found.'), { code: 128 });
        }
    });

    // 2. 非 128 错误但 tasklist 确认 PID 已不存在 → 成功返回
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
    assert.equal(callsMissing.length, 2);
    assert.equal(callsMissing[1].file, 'tasklist');

    // 3. taskkill 失败且 tasklist 显示进程仍存活 → 必须向上抛出错误
    await assert.rejects(
        () => terminateProcessTree(44444, {
            platform: 'win32',
            execFileFn: async (file) => {
                if (file === 'taskkill') {
                    throw Object.assign(new Error('ERROR: Access is denied.'), { code: 1 });
                }
                return { stdout: '"node.exe","44444","Console","1","20,000 K"\r\n' };
            }
        }),
        /终止 Windows 进程树失败.*Access is denied/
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
