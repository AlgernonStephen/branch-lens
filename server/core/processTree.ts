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
    return execFileAsync(file, args);
}

function isWindowsProcessNotFound(error: unknown): boolean {
    if (!error || typeof error !== 'object')
        return false;
    const err = error as { code?: unknown; status?: unknown; stderr?: unknown; stdout?: unknown; message?: unknown };
    if (err.code === 128 || err.status === 128)
        return true;
    const text = `${String(err.stderr ?? '')}\n${String(err.stdout ?? '')}\n${String(err.message ?? '')}`;
    return /not found|找不到进程|没有找到进程/i.test(text);
}

async function isWindowsPidStillPresent(
    pid: number,
    execFn: (file: string, args: string[]) => Promise<ExecFileOutput | void>
): Promise<boolean | null> {
    try {
        const res = await execFn('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
        const out = res && typeof res === 'object' && 'stdout' in res
            ? String(res.stdout ?? '')
            : '';
        if (!out.trim())
            return null;
        return new RegExp(`"${pid}"`).test(out);
    }
    catch {
        return null;
    }
}

/**
 * 可靠地终止整个进程树（供依赖安装、预览子进程、Codex 子进程共用）：
 * - Unix（macOS / Linux）：要求子进程以 `detached: true` 启动，先向整个进程组 `-pid` 发送初始信号
 *   （默认 SIGTERM）；不因直接子进程先退出而取消强杀计时，持续以 `process.kill(-pid, 0)` 探测进程组，
 *   直到整组返回 ESRCH 或宽限期满后发送 `process.kill(-pid, 'SIGKILL')` 并确认整组终止。
 *   遇到非 ESRCH 错误（如 EPERM）立即向上抛出，绝不当成存活继续等待或吞错。
 * - Windows：通过 `execFile('taskkill', ['/pid', String(pid), '/T', '/F'])` 强制终止进程树；
 *   仅当退出码为 128 或 `tasklist` 确认进程已不存在时视为成功，其余错误一律抛出。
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
            if (isWindowsProcessNotFound(error)) {
                return;
            }
            const stillPresent = await isWindowsPidStillPresent(pid, execFn);
            if (stillPresent === false) {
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

    const signalGroup = (sig: NodeJS.Signals | 0): 'alive' | 'gone' => {
        try {
            killFn(-pid, sig);
            return 'alive';
        }
        catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ESRCH') {
                return 'gone';
            }
            const detail = error instanceof Error ? error.message : String(error);
            throw new Error(
                `终止进程组失败（PGID ${pid}，信号 ${String(sig)}，错误码 ${code || 'UNKNOWN'}）：${detail}`,
                { cause: error }
            );
        }
    };

    // 1. 先发送初始信号（SIGTERM / SIGINT）
    if (signalGroup(initialSignal) === 'gone') {
        return;
    }

    // 2. 在宽限期内持续探测整个进程组（不因直接子进程退出而提前放弃）
    const deadline = Date.now() + Math.max(0, graceMs);
    while (Date.now() < deadline) {
        await sleep(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())));
        if (signalGroup(0) === 'gone') {
            return;
        }
    }

    // 3. 宽限期满后无论直接子进程是否已退出，对整个进程组发送 SIGKILL（ESRCH 视为已退出）
    if (signalGroup('SIGKILL') === 'gone') {
        return;
    }

    // 4. 等待内核完成进程组回收（最多额外等待 1000ms）
    const reapDeadline = Date.now() + 1000;
    while (Date.now() < reapDeadline) {
        if (signalGroup(0) === 'gone') {
            return;
        }
        await sleep(20);
    }

    if (signalGroup(0) !== 'gone') {
        throw new Error(`终止进程组超时：PGID ${pid} 在 SIGKILL 后仍未退出`);
    }
}
