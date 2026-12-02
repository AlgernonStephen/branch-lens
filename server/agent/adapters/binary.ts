import { execFile, spawn } from 'node:child_process';
import { constants, promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { terminateProcessTree, type TerminateProcessTreeOptions } from '../../core/processTree.js';
import type { AgentDetectResult, AgentRunOptions, AgentRunOutcome } from './types.js';

const exec = promisify(execFile);

export function officialCliPaths(command: string): string[] {
    const bin = process.platform === 'win32' ? command + '.exe' : command;
    return [
        ...(command === 'opencode' ? [path.join(homedir(), '.opencode', 'bin', bin)] : []),
        path.join(homedir(), '.local', 'bin', bin),
        ...(process.platform === 'win32' ? [] : ['/opt/homebrew/bin/' + bin, '/usr/local/bin/' + bin])
    ];
}

async function executable(file: string) {
    try {
        await fs.access(file, constants.X_OK);
        return (await fs.stat(file)).isFile();
    } catch (error) {
        if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code!)) return false;
        throw error;
    }
}

export async function resolveCliBinary(command: string, fallbackPaths: string[] = []): Promise<string | null> {
    const explicit = command.includes('/') || (process.platform === 'win32' && command.includes('\\'));
    const names = process.platform === 'win32' && !path.extname(command) ? [command + '.exe', command + '.com'] : [command];
    const candidates = explicit ? [command] : [
        ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean).flatMap(dir => names.map(name => path.join(dir, name))),
        ...fallbackPaths
    ];
    for (const candidate of candidates) {
        const file = path.resolve(candidate.startsWith('~/') ? path.join(homedir(), candidate.slice(2)) : candidate);
        if (await executable(file)) return file;
    }
    return null;
}

export async function detectCliBinary(command: string, fallbackPaths?: string[], versionArgs = ['--version']): Promise<AgentDetectResult> {
    const binaryPath = await resolveCliBinary(command, fallbackPaths);
    if (!binaryPath) return { installed: false };
    try {
        const { stdout, stderr } = await exec(binaryPath, versionArgs, { shell: false, timeout: 5000, killSignal: 'SIGKILL' });
        return { installed: true, binaryPath, version: (stdout || stderr).trim() || '已安装' };
    } catch {
        return { installed: false, binaryPath };
    }
}

export interface CliProcessOptions extends Pick<AgentRunOptions, 'taskId' | 'timeoutMs' | 'cancelGraceMs' | 'onPid'> {
    binary: string;
    args: string[];
    cwd: string;
    label: string;
    onLine: (line: string) => void | Promise<void>;
    terminateOptions?: Omit<TerminateProcessTreeOptions, 'graceMs'>;
}

const active = new Map<string, () => Promise<void>>();

type CliProcessOutcome = AgentRunOutcome & { failureKind?: 'exit' | 'spawn' | 'output' | 'timeout' };

export async function cancelCliProcess(taskId: string): Promise<boolean> {
    const cancel = active.get(taskId);
    if (!cancel) return false;
    await cancel();
    return true;
}

/** NDJSON 适配器通过 onLine 消费输出，通过 cancelCliProcess 取消同一 taskId。 */
export async function runCliProcess(options: CliProcessOptions): Promise<CliProcessOutcome> {
    const { binary, args, cwd, taskId, label } = options;
    let child;
    try {
        child = spawn(binary, args, { cwd, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
        return { status: 'failed', failureKind: 'spawn', exitCode: null, processExitConfirmed: true,
            error: `启动 ${label} 失败：${(error as Error).message}` };
    }
    const pid = child.pid;
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (text: string) => { stderr += text.slice(0, 4000 - stderr.length); });

    let finish!: (code: number | null) => void;
    const closed = new Promise<number | null>(resolve => { finish = resolve; });
    let spawnError: Error | undefined;
    child.once('error', error => { spawnError = error; finish(null); });
    child.once('close', finish);
    let termination: Promise<Error | undefined> | undefined;
    const stop = () => termination ??= terminateProcessTree(pid, {
        ...options.terminateOptions, graceMs: options.cancelGraceMs
    }).then(() => undefined, (error: Error) => {
        // 终止失败时子孙可能仍持有管道。释放本端句柄并向上游明确报告未确认。
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        finish(null);
        return error;
    });
    child.once('exit', () => { void stop(); });

    let cancelled = false, timedOut = false;
    active.set(taskId, async () => {
        cancelled = true;
        const error = await stop();
        if (error) throw error;
    });
    const timer = setTimeout(() => { timedOut = true; void stop(); }, options.timeoutMs ?? 20 * 60_000);
    timer.unref();

    let outputError: Error | undefined;
    const failedOutput = (error: Error) => { outputError = error; void stop(); };
    let queue = Promise.resolve().then(() => pid === undefined ? undefined : options.onPid?.(pid)).catch(failedOutput);
    lines.on('line', line => { queue = queue.then(() => { if (!outputError) return options.onLine(line); }).catch(failedOutput); });
    try {
        const exitCode = await closed;
        const terminationError = await stop();
        await queue;
        const base = { agentPid: pid, exitCode, processExitConfirmed: !terminationError };
        if (terminationError) return { ...base, status: 'failed', terminationFailed: true,
            error: `终止 ${label} 进程树失败，已保留临时工作区：${terminationError.message}` };
        if (cancelled) return { ...base, status: 'cancelled' };
        if (timedOut) return { ...base, status: 'failed', failureKind: 'timeout', error: `${label} 任务执行超时` };
        if (spawnError || outputError || exitCode !== 0) {
            const detail = spawnError?.message ?? outputError?.message ?? `退出码 ${exitCode} ${stderr.trim()}`.trimEnd();
            return { ...base, status: 'failed', failureKind: spawnError ? 'spawn' : outputError ? 'output' : 'exit',
                error: `${label} 执行失败：${detail}` };
        }
        return { ...base, status: 'succeeded' };
    } finally {
        clearTimeout(timer);
        lines.close();
        active.delete(taskId);
    }
}
