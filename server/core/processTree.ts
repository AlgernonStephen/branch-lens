import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface ExecFileOutput {
    stdout?: string | Buffer;
    stderr?: string | Buffer;
}

export interface TerminateProcessTreeOptions {
    /** 优雅退出宽限期（毫秒），默认 3000ms */
    graceMs?: number;
    /** Unix 下探测进程组存活的轮询间隔（毫秒），默认 50ms */
    pollIntervalMs?: number;
    /** Unix 首次发送的信号，默认 SIGTERM（如 Codex 可传 SIGINT） */
    initialSignal?: NodeJS.Signals;
    /** 依赖注入：目标平台（默认 process.platform） */
    platform?: NodeJS.Platform;
    /** 依赖注入：Unix 信号发送函数（默认 process.kill） */
    killFn?: (pid: number, signal: NodeJS.Signals | 0) => void;
    /** 依赖注入：Windows taskkill/tasklist 执行函数（默认 execFile） */
    execFileFn?: (file: string, args: string[]) => Promise<ExecFileOutput | void>;
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

function defaultKill(pid: number, signal: NodeJS.Signals | 0): void {
    process.kill(pid, signal);
}

async function defaultExecFile(file: string, args: string[]): Promise<ExecFileOutput> {
    return execFileAsync(file, args, { shell: false });
}

export type ProcessProbeState = 'alive' | 'exited' | 'unknown';

export interface ProbeProcessOptions {
    /** 依赖注入：目标平台（默认 process.platform） */
    platform?: NodeJS.Platform;
    /** 依赖注入：Unix 信号发送函数（默认 process.kill） */
    killFn?: (pid: number, signal: NodeJS.Signals | 0) => void;
    /** 依赖注入：Windows tasklist 执行函数（默认 execFile） */
    execFileFn?: (file: string, args: string[]) => Promise<ExecFileOutput | void>;
}

function isWindowsExitCode128(error: unknown): boolean {
    if (!error || typeof error !== 'object')
        return false;
    const err = error as { code?: unknown; status?: unknown };
    return err.code === 128 || err.status === 128;
}

/**
 * 探测目标进程是否已退出：
 * - Unix：以 `kill(pid, 0)` 与进程组 `kill(-pid, 0)` 双重探测；仅当均返回 ESRCH 时判定为 `'exited'`，
 *   任意一个存活则返回 `'alive'`，遇到非 ESRCH 错误（如 EPERM）返回 `'unknown'`。
 * - Windows：执行 `tasklist /FI "PID eq <pid>" /NH`；输出非空且不含该 PID 时判定为 `'exited'`，
 *   包含该 PID 返回 `'alive'`，命令失败或输出为空无法确认时返回 `'unknown'`。
 */
export async function probeProcessAlive(
    pid: number | undefined | null,
    options: ProbeProcessOptions = {}
): Promise<ProcessProbeState> {
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
        return 'unknown';
    }

    const platform = options.platform ?? process.platform;
    if (platform === 'win32') {
        const execFn = options.execFileFn ?? defaultExecFile;
        try {
            const res = await execFn('tasklist', ['/FI', `PID eq ${pid}`, '/NH']);
            const out = res && typeof res === 'object' && 'stdout' in res
                ? String(res.stdout ?? '')
                : '';
            if (!out.trim()) {
                return 'unknown';
            }
            const pidPattern = new RegExp(`(?<!\\d)${pid}(?!\\d)`);
            return pidPattern.test(out) ? 'alive' : 'exited';
        }
        catch {
            return 'unknown';
        }
    }

    const killFn = options.killFn ?? defaultKill;
    const probeTarget = (target: number): ProcessProbeState => {
        try {
            killFn(target, 0);
            return 'alive';
        }
        catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ESRCH') {
                return 'exited';
            }
            return 'unknown';
        }
    };

    const selfState = probeTarget(pid);
    if (selfState !== 'exited') {
        return selfState;
    }
    return probeTarget(-pid);
}

/**
 * 可靠地终止整个进程树（供依赖安装、预览子进程、Codex 子进程共用）：
 * - Unix（macOS / Linux）：要求子进程以 `detached: true` 启动，先向整个进程组 `-pid` 发送初始信号
 *   （默认 SIGTERM）；不因直接子进程先退出而取消强杀计时，持续以 `process.kill(-pid, 0)` 探测进程组，
 *   直到整组返回 ESRCH 或宽限期满后发送 `process.kill(-pid, 'SIGKILL')` 并确认整组终止。
 *   遇到非 ESRCH 错误（如 EPERM）立即向上抛出，绝不当成存活继续等待或吞错。
 * - Windows：通过 `execFile('taskkill', ['/pid', String(pid), '/T', '/F'])` 强制终止进程树；
 *   仅接受两种确定的“进程不存在”证据：退出码为 128，或 `tasklist /FI "PID eq <pid>" /NH` 输出中不含该 PID；
 *   绝不基于报错字符串匹配“not found”，其余情况或无法确认时一律抛出错误。
 */
export async function terminateProcessTree(
    pid: number | undefined,
    options: TerminateProcessTreeOptions = {}
): Promise<void> {
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
        return;
    }

    const platform = options.platform ?? process.platform;
    if (platform === 'win32') {
        const execFn = options.execFileFn ?? defaultExecFile;
        try {
            await execFn('taskkill', ['/pid', String(pid), '/T', '/F']);
            return;
        }
        catch (error) {
            if (isWindowsExitCode128(error)) {
                return;
            }
            const probe = await probeProcessAlive(pid, { platform: 'win32', execFileFn: execFn });
            if (probe === 'exited') {
                return;
            }
            const detail = error instanceof Error ? error.message : String(error);
            throw new Error(`终止 Windows 进程树失败（PID ${pid}）：${detail}`, { cause: error });
        }
    }

    const killFn = options.killFn ?? defaultKill;
    const initialSignal = options.initialSignal ?? 'SIGTERM';
    const graceMs = options.graceMs ?? 3000;
    const pollIntervalMs = Math.max(10, options.pollIntervalMs ?? 50);

    const signalGroup = (sig: NodeJS.Signals | 0): { state: 'alive' | 'gone' | 'eperm'; error?: Error } => {
        try {
            killFn(-pid, sig);
            return { state: 'alive' };
        }
        catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ESRCH') {
                return { state: 'gone' };
            }
            const detail = error instanceof Error ? error.message : String(error);
            const wrapped = new Error(
                `终止进程组失败（PGID ${pid}，信号 ${String(sig)}，错误码 ${code || 'UNKNOWN'}）：${detail}`,
                { cause: error }
            );
            if (code === 'EPERM') {
                return { state: 'eperm', error: wrapped };
            }
            throw wrapped;
        }
    };

    // 1. 先发送初始信号（SIGTERM / SIGINT）。首次发信号即 EPERM 说明无权操作该进程组，必须立即抛出
    const initialRes = signalGroup(initialSignal);
    if (initialRes.state === 'gone') {
        return;
    }
    if (initialRes.state === 'eperm') {
        throw initialRes.error!;
    }

    // 说明：已成功向 PGID 发送过信号（确认归属权）。在 macOS XNU 内核中，进程组收到 SIGINT/SIGKILL 进入
    // exit1()/P_WEXIT/zombie 回收过渡期时，kill(-pid, 0) 与 kill(-pid, SIGKILL) 可能瞬时返回 EPERM，
    // 数十毫秒后才变为 ESRCH。因此对“已确认归属后的瞬时 EPERM”不能误判为已退出，也不应立即失败，
    // 而是继续等待直到真正观察到 ESRCH；若超过回收窗口仍未变为 ESRCH 则原样抛出该 EPERM 错误。
    let lastEpermError: Error | undefined;

    // 2. 在宽限期内持续探测整个进程组（不因直接子进程退出而提前放弃）
    const deadline = Date.now() + Math.max(0, graceMs);
    while (Date.now() < deadline) {
        await sleep(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())));
        const pollRes = signalGroup(0);
        if (pollRes.state === 'gone') {
            return;
        }
        if (pollRes.state === 'eperm') {
            lastEpermError = pollRes.error;
        }
        else {
            lastEpermError = undefined;
        }
    }

    // 3. 宽限期满后无论直接子进程是否已退出，对整个进程组发送 SIGKILL（ESRCH 视为已退出）
    const killRes = signalGroup('SIGKILL');
    if (killRes.state === 'gone') {
        return;
    }
    if (killRes.state === 'eperm') {
        lastEpermError = killRes.error;
    }
    else {
        lastEpermError = undefined;
    }

    // 4. 等待内核完成进程组回收（最多额外等待 2000ms，期间持续探测直到确切观察到 ESRCH）
    const reapDeadline = Date.now() + 2000;
    while (Date.now() < reapDeadline) {
        const reapRes = signalGroup(0);
        if (reapRes.state === 'gone') {
            return;
        }
        if (reapRes.state === 'eperm') {
            lastEpermError = reapRes.error;
        }
        else {
            lastEpermError = undefined;
        }
        await sleep(20);
    }

    const finalRes = signalGroup(0);
    if (finalRes.state === 'gone') {
        return;
    }
    if (finalRes.state === 'eperm') {
        throw finalRes.error!;
    }
    if (lastEpermError) {
        throw lastEpermError;
    }
    throw new Error(`终止进程组超时：PGID ${pid} 在 SIGKILL 后仍未退出`);
}
