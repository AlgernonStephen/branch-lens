import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { promisify } from 'node:util';
import { terminateProcessTree, type TerminateProcessTreeOptions } from '../../core/processTree.js';
import type { AgentEventBrief } from '../../types.js';

const execFileAsync = promisify(execFile);

export type CodexSandboxMode = 'workspace-write' | 'read-only';

export interface CodexDetectResult {
    installed: boolean;
    version?: string;
}

export interface CodexStructuredResult {
    summary?: string;
    changedFiles?: string[];
    deviations?: string[];
    checks?: Array<{ command: string; passed: boolean; output: string | null }>;
    needsHuman?: string | null;
    notes?: string | null;
}

export interface CodexRunOptions {
    taskId: string;
    worktreePath: string;
    sandbox: CodexSandboxMode;
    model: string;
    prompt: string;
    images: string[];
    schemaPath: string;
    resultPath: string;
    timeoutMs?: number;
    cancelGraceMs?: number;
    onPid?: (pid: number) => void | Promise<void>;
    onEvent?: (rawLine: string, brief: AgentEventBrief) => void | Promise<void>;
    onSessionId?: (sessionId: string) => void | Promise<void>;
}

export interface CodexRunOutcome {
    status: 'succeeded' | 'failed' | 'cancelled';
    exitCode: number | null;
    codexSessionId?: string;
    codexPid?: number;
    /** 是否已确认子进程树彻底退出；仅在为 true 时调用方才允许清理 worktree */
    processExitConfirmed: boolean;
    error?: string;
    /** 若终止进程树本身发生错误（如 EPERM / taskkill 失败），设为 true，调用方严禁继续清理 worktree */
    terminationFailed?: boolean;
    structured?: CodexStructuredResult;
}

export interface AgentAdapter {
    readonly id: 'codex';
    detect(): Promise<CodexDetectResult>;
    run(options: CodexRunOptions): Promise<CodexRunOutcome>;
    cancel(taskId: string): Promise<boolean>;
}

interface ParsedCodexLine {
    brief: AgentEventBrief;
    sessionId?: string;
    turnFailedMessage?: string;
    topLevelErrorMessage?: string;
}

function extractMessageText(value: unknown): string {
    if (typeof value === 'string')
        return value.trim();
    if (value && typeof value === 'object') {
        const obj = value as Record<string, unknown>;
        if (typeof obj.message === 'string' && obj.message.trim())
            return obj.message.trim();
        if (typeof obj.text === 'string' && obj.text.trim())
            return obj.text.trim();
        if (obj.error)
            return extractMessageText(obj.error);
    }
    return '';
}

function extractSessionId(obj: Record<string, unknown>): string | undefined {
    for (const key of ['thread_id', 'session_id', 'sessionId']) {
        if (typeof obj[key] === 'string' && (obj[key] as string).trim()) {
            return (obj[key] as string).trim();
        }
    }
    if (obj.thread && typeof obj.thread === 'object') {
        const id = (obj.thread as Record<string, unknown>).id;
        if (typeof id === 'string' && id.trim())
            return id.trim();
    }
    return undefined;
}

function formatCommandItem(item: Record<string, unknown>): string {
    const cmd = typeof item.command === 'string'
        ? item.command
        : Array.isArray(item.command)
            ? item.command.map(String).join(' ')
            : extractMessageText(item);
    const exitCode = typeof item.exit_code === 'number' ? item.exit_code : typeof item.exitCode === 'number' ? item.exitCode : undefined;
    if (exitCode !== undefined) {
        return `执行命令：${cmd || '(未知命令)'}（退出码 ${exitCode}）`;
    }
    return `执行命令：${cmd || '(未知命令)'}`;
}

function formatFileChangeItem(item: Record<string, unknown>): string {
    if (Array.isArray(item.changes) && item.changes.length > 0) {
        const names = item.changes
            .map(entry => {
                if (typeof entry === 'string')
                    return entry;
                if (entry && typeof entry === 'object') {
                    const e = entry as Record<string, unknown>;
                    const p = typeof e.path === 'string' ? e.path : '';
                    const kind = typeof e.kind === 'string' ? e.kind : '';
                    return kind && p ? `${kind} ${p}` : p || kind;
                }
                return '';
            })
            .filter(Boolean)
            .slice(0, 6);
        if (names.length > 0)
            return `文件改动：${names.join('、')}`;
    }
    if (typeof item.path === 'string' && item.path) {
        return `文件改动：${item.path}`;
    }
    return `文件改动：${extractMessageText(item) || '已更新工作区文件'}`;
}

/**
 * 解析单行 Codex `--json` 输出：
 * - 严格区分 `item.type === 'error'`（Codex 启动/运行期的非致命警告，不代表任务失败）与
 *   `type === 'turn.failed'` / 顶层 `type === 'error'`；
 * - 遇到无法识别的事件类型或非 JSON 文本时原样保留并映射为 `kind = 'status'`。
 */
export function parseCodexJsonLine(rawLine: string): ParsedCodexLine {
    const ts = new Date().toISOString();
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawLine);
    }
    catch {
        return {
            brief: { ts, kind: 'status', text: rawLine }
        };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
            brief: { ts, kind: 'status', text: rawLine }
        };
    }

    const obj = parsed as Record<string, unknown>;
    const sessionId = extractSessionId(obj);
    const type = typeof obj.type === 'string' ? obj.type : '';

    if (type === 'thread.started') {
        return {
            sessionId,
            brief: { ts, kind: 'status', text: sessionId ? `Codex 会话已启动（${sessionId}）` : 'Codex 会话已启动' }
        };
    }

    if (type === 'turn.started') {
        return {
            sessionId,
            brief: { ts, kind: 'status', text: '开始执行任务轮次' }
        };
    }

    if (type === 'turn.completed') {
        return {
            sessionId,
            brief: { ts, kind: 'status', text: '任务轮次执行完成' }
        };
    }

    if (type === 'turn.failed') {
        const msg = extractMessageText(obj.error) || extractMessageText(obj) || 'Codex 执行轮次失败';
        return {
            sessionId,
            turnFailedMessage: msg,
            brief: { ts, kind: 'error', text: msg }
        };
    }

    if (type === 'error') {
        const msg = extractMessageText(obj) || rawLine;
        return {
            sessionId,
            topLevelErrorMessage: msg,
            brief: { ts, kind: 'error', text: msg }
        };
    }

    if ((type === 'item.completed' || type === 'item.started' || type === 'item.updated') && obj.item && typeof obj.item === 'object') {
        const item = obj.item as Record<string, unknown>;
        const itemType = typeof item.type === 'string' ? item.type : '';
        if (itemType === 'reasoning' || itemType === 'thinking') {
            return {
                sessionId,
                brief: { ts, kind: 'thinking', text: extractMessageText(item) || '正在思考分析…' }
            };
        }
        if (itemType === 'command_execution') {
            return {
                sessionId,
                brief: { ts, kind: 'command', text: formatCommandItem(item) }
            };
        }
        if (itemType === 'file_change') {
            return {
                sessionId,
                brief: { ts, kind: 'file_change', text: formatFileChangeItem(item) }
            };
        }
        if (itemType === 'agent_message') {
            return {
                sessionId,
                brief: { ts, kind: 'message', text: extractMessageText(item) || rawLine }
            };
        }
        if (itemType === 'error') {
            // Codex 启动期可能输出若干条 item.type=error 警告（如 feature/model metadata 提示），不是任务失败
            const warn = extractMessageText(item) || rawLine;
            return {
                sessionId,
                brief: { ts, kind: 'status', text: `提示：${warn}` }
            };
        }
    }

    return {
        sessionId,
        brief: { ts, kind: 'status', text: rawLine }
    };
}

interface ActiveCodexProcess {
    child: ChildProcess;
    cancelled: boolean;
    cancelGraceMs: number;
    cancelPromise?: Promise<void>;
    terminationError?: Error;
    onTerminationError?: (err: Error) => void;
}

export interface CodexAdapterOptions {
    binary?: string;
    terminateOptions?: Omit<TerminateProcessTreeOptions, 'graceMs' | 'initialSignal'>;
}

export class CodexAdapter implements AgentAdapter {
    readonly id = 'codex' as const;
    private active = new Map<string, ActiveCodexProcess>();
    private readonly binary: string;
    private readonly terminateOptions?: Omit<TerminateProcessTreeOptions, 'graceMs' | 'initialSignal'>;

    constructor(binaryOrOptions: string | CodexAdapterOptions = 'codex') {
        if (typeof binaryOrOptions === 'string') {
            this.binary = binaryOrOptions;
        }
        else {
            this.binary = binaryOrOptions.binary ?? 'codex';
            this.terminateOptions = binaryOrOptions.terminateOptions;
        }
    }

    async detect(): Promise<CodexDetectResult> {
        try {
            const { stdout, stderr } = await execFileAsync(this.binary, ['--version'], { timeout: 10000 });
            const version = (stdout || stderr).trim();
            return { installed: true, version: version || '已安装' };
        }
        catch {
            return { installed: false };
        }
    }

    async cancel(taskId: string): Promise<boolean> {
        const proc = this.active.get(taskId);
        if (!proc)
            return false;
        proc.cancelled = true;
        if (!proc.cancelPromise) {
            proc.cancelPromise = terminateProcessTree(proc.child.pid, {
                ...this.terminateOptions,
                initialSignal: 'SIGINT',
                graceMs: proc.cancelGraceMs
            }).catch((err) => {
                const error = err instanceof Error ? err : new Error(String(err));
                proc.terminationError = error;
                proc.onTerminationError?.(error);
                throw error;
            });
            // 防止并发调用方尚未 await 时产生 unhandledRejection，同时保留拒绝状态给 await proc.cancelPromise
            proc.cancelPromise.then(() => {}, () => {});
        }
        await proc.cancelPromise;
        return true;
    }

    async run(options: CodexRunOptions): Promise<CodexRunOutcome> {
        if (options.sandbox !== 'workspace-write' && options.sandbox !== 'read-only') {
            throw new Error(`不允许的 Codex 沙箱级别：${String(options.sandbox)}`);
        }
        const model = options.model.trim();
        if (!model || model.startsWith('-') || /[\x00-\x20\x7f]/.test(model)) {
            throw new Error(`无效的 Codex 模型名称：${options.model}`);
        }

        const args: string[] = [
            'exec',
            '--json',
            '-m', model,
            '-C', options.worktreePath,
            '-s', options.sandbox,
            ...options.images.flatMap(img => ['-i', img]),
            '--output-schema', options.schemaPath,
            '-o', options.resultPath,
            options.prompt
        ];

        const timeoutMs = options.timeoutMs ?? 20 * 60 * 1000;
        const cancelGraceMs = options.cancelGraceMs ?? 5000;

        const child = spawn(this.binary, args, {
            cwd: options.worktreePath,
            shell: false,
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe']
        });

        const record: ActiveCodexProcess = {
            child,
            cancelled: false,
            cancelGraceMs
        };
        this.active.set(options.taskId, record);

        const codexPid = typeof child.pid === 'number' && child.pid > 0 ? child.pid : undefined;
        let codexSessionId: string | undefined;
        let turnFailedMessage: string | undefined;
        let topLevelErrorMessage: string | undefined;
        let timedOut = false;
        let stdoutBuffer = '';
        let stderrText = '';
        let eventQueue: Promise<void> = codexPid !== undefined
            ? Promise.resolve().then(() => options.onPid?.(codexPid)).catch(() => {})
            : Promise.resolve();

        const handleLine = (line: string) => {
            const trimmed = line.trim();
            if (!trimmed)
                return;
            const parsed = parseCodexJsonLine(trimmed);
            if (parsed.sessionId && !codexSessionId) {
                codexSessionId = parsed.sessionId;
                const sid = codexSessionId;
                eventQueue = eventQueue.then(() => options.onSessionId?.(sid)).catch(() => {});
            }
            if (parsed.turnFailedMessage) {
                turnFailedMessage = parsed.turnFailedMessage;
            }
            if (parsed.topLevelErrorMessage) {
                topLevelErrorMessage = parsed.topLevelErrorMessage;
            }
            eventQueue = eventQueue.then(() => options.onEvent?.(trimmed, parsed.brief)).catch(() => {});
        };

        child.stdout.on('data', (chunk: Buffer) => {
            stdoutBuffer += chunk.toString('utf8');
            const lines = stdoutBuffer.split(/\r?\n/);
            stdoutBuffer = lines.pop() ?? '';
            for (const line of lines) {
                handleLine(line);
            }
        });

        child.stderr.on('data', (chunk: Buffer) => {
            if (stderrText.length < 4000) {
                stderrText += chunk.toString('utf8');
            }
        });

        let timeoutPromise: Promise<void> | null = null;
        let timeoutTerminationError: Error | undefined;
        let resolveWait!: (res: { code: number | null; spawnErr?: Error; terminationErr?: Error }) => void;
        let settled = false;
        const settleWait = (res: { code: number | null; spawnErr?: Error; terminationErr?: Error }) => {
            if (settled)
                return;
            settled = true;
            resolveWait(res);
        };

        record.onTerminationError = (err) => {
            settleWait({ code: null, terminationErr: err });
        };

        const timer = setTimeout(() => {
            timedOut = true;
            timeoutPromise = terminateProcessTree(child.pid, {
                ...this.terminateOptions,
                initialSignal: 'SIGINT',
                graceMs: cancelGraceMs
            }).catch((err) => {
                const error = err instanceof Error ? err : new Error(String(err));
                timeoutTerminationError = error;
                settleWait({ code: null, terminationErr: error });
            });
        }, timeoutMs);
        timer.unref?.();

        const exitResult = await new Promise<{ code: number | null; spawnErr?: Error; terminationErr?: Error }>((resolve) => {
            resolveWait = resolve;
            child.once('error', (err) => {
                settleWait({ code: null, spawnErr: err });
            });
            child.once('close', (code) => {
                settleWait({ code });
            });
        });

        clearTimeout(timer);

        // 若被取消或超时，务必等待整个进程树终止尝试完成；若终止本身失败则绝不吞错
        let terminationErr: Error | undefined = exitResult.terminationErr || record.terminationError || timeoutTerminationError;
        if (record.cancelPromise) {
            try {
                await record.cancelPromise;
            }
            catch (err) {
                terminationErr = terminationErr || (err instanceof Error ? err : new Error(String(err)));
            }
        }
        if (timeoutPromise) {
            await timeoutPromise;
            terminationErr = terminationErr || timeoutTerminationError;
        }
        this.active.delete(options.taskId);

        if (stdoutBuffer.trim()) {
            handleLine(stdoutBuffer);
        }
        await eventQueue;

        if (terminationErr) {
            return {
                status: record.cancelled ? 'cancelled' : 'failed',
                exitCode: exitResult.code,
                codexSessionId,
                codexPid,
                processExitConfirmed: false,
                terminationFailed: true,
                error: `终止 Codex 进程树失败，已保留临时工作区：${terminationErr.message}`
            };
        }

        if (record.cancelled) {
            return {
                status: 'cancelled',
                exitCode: exitResult.code,
                codexSessionId,
                codexPid,
                processExitConfirmed: true
            };
        }

        if (timedOut) {
            const minutes = Math.max(1, Math.round(timeoutMs / 60000));
            return {
                status: 'failed',
                exitCode: exitResult.code,
                codexSessionId,
                codexPid,
                processExitConfirmed: true,
                error: `Codex 任务执行超时（超过 ${minutes} 分钟）`
            };
        }

        if (exitResult.spawnErr) {
            const code = (exitResult.spawnErr as NodeJS.ErrnoException).code;
            return {
                status: 'failed',
                exitCode: null,
                codexSessionId,
                codexPid,
                processExitConfirmed: true,
                error: code === 'ENOENT'
                    ? '未检测到 codex 命令，请先安装 Codex CLI'
                    : `启动 Codex 失败：${exitResult.spawnErr.message}`
            };
        }

        // 任务成败只看进程退出码与是否出现 turn.failed（item.type=error 警告不构成失败）
        if (turnFailedMessage || exitResult.code !== 0) {
            const reason = turnFailedMessage
                || topLevelErrorMessage
                || stderrText.trim()
                || `Codex 执行失败（退出码 ${exitResult.code}）`;
            return {
                status: 'failed',
                exitCode: exitResult.code,
                codexSessionId,
                codexPid,
                processExitConfirmed: true,
                error: reason
            };
        }

        let structured: CodexStructuredResult | undefined;
        try {
            const rawOut = (await fs.readFile(options.resultPath, 'utf8')).trim();
            if (rawOut) {
                try {
                    structured = JSON.parse(rawOut) as CodexStructuredResult;
                }
                catch {
                    structured = { summary: rawOut };
                }
            }
        }
        catch {
        }

        return {
            status: 'succeeded',
            exitCode: 0,
            codexSessionId,
            codexPid,
            processExitConfirmed: true,
            structured
        };
    }
}
