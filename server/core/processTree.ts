import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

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
    /** 依赖注入：Windows taskkill 执行函数（默认 execFile） */
    execFileFn?: (file: string, args: string[]) => Promise<unknown>;
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

function defaultKill(pid: number, signal: NodeJS.Signals | 0): void {
    process.kill(pid, signal);
}

async function defaultExecFile(file: string, args: string[]): Promise<unknown> {
    return execFileAsync(file, args);
}

/**
 * 可靠地终止整个进程树（供依赖安装、预览子进程、Codex 子进程共用）：
 * - Unix（macOS / Linux）：要求子进程以 `detached: true` 启动，先向整个进程组 `-pid` 发送初始信号
 *   （默认 SIGTERM）；不因直接子进程先退出而取消强杀计时，持续以 `process.kill(-pid, 0)` 探测进程组，
 *   直到整组返回 ESRCH 或宽限期满后发送 `process.kill(-pid, 'SIGKILL')` 并确认整组终止。
 * - Windows：通过 `execFile('taskkill', ['/pid', String(pid), '/T', '/F'])` 强制终止进程树并等待返回。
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
        }
        catch {
            // 进程已退出时 taskkill 返回非零退出码（如 128），忽略即可
        }
        return;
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
            return 'alive';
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
}
