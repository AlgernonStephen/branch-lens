import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { promisify } from 'node:util';
import { terminateProcessTree, type TerminateProcessTreeOptions } from '../../core/processTree.js';
import { buildCodexMcpConfigArgs } from '../../mcp/codexArgs.js';
import { isCurrentProcessRuntimeLive } from '../../mcp/runtime.js';
import type { AgentEventBrief, TaskPlan } from '../../types.js';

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
    /**
     * 若提供，优先调用 `codex exec resume` 续接已有会话：
     * - 实测 `codex exec resume` 支持：`-m`、`-i`、`--json`、`--output-schema`、`-o`、`-c key=value`、`--ephemeral`；
     * - 实测 `codex exec resume` 不支持：`-s`（sandbox）与 `-C`（工作目录）；
     * - 因此 resume 时改用 `-c sandbox_mode="<sandbox>"` 配置沙箱，并通过 `spawn(..., { cwd: worktreePath })` 切换目录；
     * - 若 CLI 拒绝该配置项或会话不可恢复，且提供了 `fallbackPrompt`，适配器会自动退回为新开会话（`codex exec -s <sandbox> -C <wt>`）并附带已确认方案全文。
     */
    resumeSessionId?: string;
    /** resume 不可用时退回新开会话所使用的完整提示词（含已确认方案或完整上下文） */
    fallbackPrompt?: string;
    /** resume 退回新开会话时使用的附图列表（默认沿用 options.images） */
    fallbackImages?: string[];
    /** 是否向 Codex CLI 注入 BranchLens MCP Server 及 7 个工具逐项放行配置（默认 true） */
    enableMcp?: boolean;
    /** 可选覆盖 MCP `-c` 参数（用于测试或自定义入口） */
    mcpConfigArgs?: string[];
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
    /** 本次是否实际经由 `codex exec resume` 完成 */
    usedResume?: boolean;
    /** 若 resume 失败并自动退回新会话，记录退回原因供诊断 */
    fallbackReason?: string;
    structured?: CodexStructuredResult;
    /** 通用原始结构化 JSON（如 plan.schema.json 的 TaskPlan 输出） */
    rawStructured?: unknown;
    planStructured?: TaskPlan;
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
    hasWorkProgress?: boolean;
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

function isTaskPlanShape(value: unknown): value is TaskPlan {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return false;
    const obj = value as Record<string, unknown>;
    return typeof obj.summary === 'string'
        && Array.isArray(obj.steps)
        && Array.isArray(obj.files)
        && Array.isArray(obj.risks)
        && Array.isArray(obj.questions);
}

/**
 * 判断一次 `codex exec resume` 失败是否属于 CLI 参数/配置项不兼容或会话无法续接，
 * 仅在此类“未产生实际改动的前置失败”下自动退回为新开会话，避免吞掉真实的执行失败。
 */
function isRecoverableResumeError(reason: string, hadWorkProgress: boolean): boolean {
    if (hadWorkProgress)
        return false;
    return /unknown|unexpected|unrecognized|invalid.*(arg|option|flag|config|override|sandbox|session|thread)|sandbox_mode|not\s+found.*(session|thread)|session.*not\s+found|thread.*not\s+found|cannot\s+resume|failed\s+to\s+resume|usage:\s*codex/i.test(reason);
}

function validateSafeSessionId(sessionId: string): string | undefined {
    const trimmed = sessionId.trim();
    if (!trimmed || trimmed.startsWith('-') || /[\x00-\x20\x7f]/.test(trimmed)) {
        return undefined;
    }
    return trimmed;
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
            hasWorkProgress: true,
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
                hasWorkProgress: true,
                brief: { ts, kind: 'command', text: formatCommandItem(item) }
            };
        }
        if (itemType === 'file_change') {
            return {
                sessionId,
                hasWorkProgress: true,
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

/**
 * Codex CLI 适配器：
 * - 方案阶段 / 新会话：`codex exec --json -m <model> -C <wt> -s <sandbox> [-i <img>...] --output-schema <schema> -o <out> <prompt>`
 * - 续接会话（执行 / 追问）：基于实测结果（codex-cli 0.165.0，验证日期 2026-11-27）：
 *   1. `codex exec resume` 支持 `-m`、`-i`、`--json`、`--output-schema`、`-o`、`-c key=value`、`--ephemeral`，
 *      但不支持 `-s` 与 `-C`，因此工作目录经由 `spawn(..., { cwd: worktreePath })` 绑定，沙箱经由 `-c sandbox_mode="<sandbox>"` 传入；
 *   2. 真实 CLI 沙箱生效性三组实测结论（codex-cli 0.165.0，2026-11-27）：
 *      - 实验 1：`-s read-only` 创建会话，resume 时带 `-c sandbox_mode="read-only"` 要求写文件 → 被拒绝（operation not permitted），文件未创建；
 *      - 实验 2：`-s workspace-write` 创建会话，resume 时带 `-c sandbox_mode="read-only"` 要求写文件 → 被拒绝，文件未创建（证明 `-c` 可收紧权限，并非沿用原会话设置）；
 *      - 实验 3（plan-first 全链路实跑）：`read-only` 创建会话，resume 时带 `-c sandbox_mode="workspace-write"` → 成功修改文件（证明 `-c` 可放宽权限）。
 *   3. 兼容性兜底：若未来 CLI 版本拒绝 `sandbox_mode` 配置项或会话不可恢复，自动退回为新开会话（`codex exec -s <sandbox> -C <wt>`）并在提示词中附带已确认的方案全文。
 * - 严禁传递 `--dangerously-bypass-approvals-and-sandbox`，所有参数均以数组传入（`shell: false`）。
 */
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

    private async resolveMcpArgs(options: CodexRunOptions): Promise<string[]> {
        if (options.enableMcp === false) {
            return [];
        }
        if (options.mcpConfigArgs !== undefined) {
            return options.mcpConfigArgs;
        }
        const runtimeLive = await isCurrentProcessRuntimeLive();
        if (!runtimeLive) {
            await options.onEvent?.(
                JSON.stringify({ type: 'branch_lens.mcp_skipped', reason: 'runtime_not_listening' }),
                { ts: new Date().toISOString(), kind: 'status', text: 'MCP 未启用：主服务未监听' }
            );
            return [];
        }
        return buildCodexMcpConfigArgs();
    }

    private buildFreshArgs(
        model: string,
        options: CodexRunOptions,
        prompt: string,
        images: string[],
        mcpArgs: string[]
    ): string[] {
        return [
            'exec',
            '--json',
            '-m', model,
            '-C', options.worktreePath,
            '-s', options.sandbox,
            ...mcpArgs,
            ...images.flatMap(img => ['-i', img]),
            '--output-schema', options.schemaPath,
            '-o', options.resultPath,
            prompt
        ];
    }

    private buildResumeArgs(
        model: string,
        options: CodexRunOptions,
        sessionId: string,
        mcpArgs: string[]
    ): string[] {
        // 注意：codex exec resume 不支持 -s 与 -C；工作目录通过 spawn 的 cwd 传入，沙箱通过 -c sandbox_mode="..." 传入；
        // 将 --output-schema 与 -o 放在 -i 之后，避免 CLI 解析多值参数时误吞位置参数 sessionId。
        return [
            'exec',
            'resume',
            '--json',
            '-m', model,
            '-c', `sandbox_mode="${options.sandbox}"`,
            ...mcpArgs,
            ...options.images.flatMap(img => ['-i', img]),
            '--output-schema', options.schemaPath,
            '-o', options.resultPath,
            sessionId,
            options.prompt
        ];
    }

    async run(options: CodexRunOptions): Promise<CodexRunOutcome> {
        if (options.sandbox !== 'workspace-write' && options.sandbox !== 'read-only') {
            throw new Error(`不允许的 Codex 沙箱级别：${String(options.sandbox)}`);
        }
        const model = options.model.trim();
        if (!model || model.startsWith('-') || /[\x00-\x20\x7f]/.test(model)) {
            throw new Error(`无效的 Codex 模型名称：${options.model}`);
        }

        const mcpArgs = await this.resolveMcpArgs(options);
        const safeResumeId = options.resumeSessionId ? validateSafeSessionId(options.resumeSessionId) : undefined;
        if (safeResumeId) {
            const resumeArgs = this.buildResumeArgs(model, options, safeResumeId, mcpArgs);
            const attempt = await this.executeOnce(options, resumeArgs, true);
            if (
                attempt.outcome.status === 'failed'
                && !attempt.outcome.terminationFailed
                && attempt.outcome.processExitConfirmed
                && options.fallbackPrompt
                && isRecoverableResumeError(attempt.outcome.error || '', attempt.hadWorkProgress)
            ) {
                const reason = attempt.outcome.error || 'resume 参数或会话不可用';
                await options.onEvent?.(
                    JSON.stringify({ type: 'branch_lens.resume_fallback', reason }),
                    {
                        ts: new Date().toISOString(),
                        kind: 'status',
                        text: `codex exec resume 不可用（${reason}），已自动退回为新开会话并附带已确认方案全文`
                    }
                );
                const freshArgs = this.buildFreshArgs(
                    model,
                    options,
                    options.fallbackPrompt,
                    options.fallbackImages ?? options.images,
                    mcpArgs
                );
                const fallbackAttempt = await this.executeOnce(options, freshArgs, false);
                return {
                    ...fallbackAttempt.outcome,
                    usedResume: false,
                    fallbackReason: reason
                };
            }
            return attempt.outcome;
        }

        const prompt = options.fallbackPrompt && options.resumeSessionId ? options.fallbackPrompt : options.prompt;
        const images = options.fallbackPrompt && options.resumeSessionId
            ? (options.fallbackImages ?? options.images)
            : options.images;
        const freshArgs = this.buildFreshArgs(model, options, prompt, images, mcpArgs);
        const attempt = await this.executeOnce(options, freshArgs, false);
        return attempt.outcome;
    }

    private async executeOnce(
        options: CodexRunOptions,
        args: string[],
        usedResume: boolean
    ): Promise<{ outcome: CodexRunOutcome; hadWorkProgress: boolean }> {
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
        let codexSessionId: string | undefined = usedResume ? options.resumeSessionId : undefined;
        let turnFailedMessage: string | undefined;
        let topLevelErrorMessage: string | undefined;
        let hadWorkProgress = false;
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
            if (parsed.hasWorkProgress) {
                hadWorkProgress = true;
            }
            if (parsed.sessionId && (!codexSessionId || !usedResume)) {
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
                hadWorkProgress,
                outcome: {
                    status: record.cancelled ? 'cancelled' : 'failed',
                    exitCode: exitResult.code,
                    codexSessionId,
                    codexPid,
                    processExitConfirmed: false,
                    terminationFailed: true,
                    usedResume,
                    error: `终止 Codex 进程树失败，已保留临时工作区：${terminationErr.message}`
                }
            };
        }

        if (record.cancelled) {
            return {
                hadWorkProgress,
                outcome: {
                    status: 'cancelled',
                    exitCode: exitResult.code,
                    codexSessionId,
                    codexPid,
                    processExitConfirmed: true,
                    usedResume
                }
            };
        }

        if (timedOut) {
            const minutes = Math.max(1, Math.round(timeoutMs / 60000));
            return {
                hadWorkProgress,
                outcome: {
                    status: 'failed',
                    exitCode: exitResult.code,
                    codexSessionId,
                    codexPid,
                    processExitConfirmed: true,
                    usedResume,
                    error: `Codex 任务执行超时（超过 ${minutes} 分钟）`
                }
            };
        }

        if (exitResult.spawnErr) {
            const code = (exitResult.spawnErr as NodeJS.ErrnoException).code;
            return {
                hadWorkProgress,
                outcome: {
                    status: 'failed',
                    exitCode: null,
                    codexSessionId,
                    codexPid,
                    processExitConfirmed: true,
                    usedResume,
                    error: code === 'ENOENT'
                        ? '未检测到 codex 命令，请先安装 Codex CLI'
                        : `启动 Codex 失败：${exitResult.spawnErr.message}`
                }
            };
        }

        // 任务成败只看进程退出码与是否出现 turn.failed（item.type=error 警告不构成失败）
        if (turnFailedMessage || exitResult.code !== 0) {
            const reason = turnFailedMessage
                || topLevelErrorMessage
                || stderrText.trim()
                || `Codex 执行失败（退出码 ${exitResult.code}）`;
            return {
                hadWorkProgress,
                outcome: {
                    status: 'failed',
                    exitCode: exitResult.code,
                    codexSessionId,
                    codexPid,
                    processExitConfirmed: true,
                    usedResume,
                    error: reason
                }
            };
        }

        let structured: CodexStructuredResult | undefined;
        let rawStructured: unknown;
        let planStructured: TaskPlan | undefined;
        try {
            const rawOut = (await fs.readFile(options.resultPath, 'utf8')).trim();
            if (rawOut) {
                try {
                    const parsedJson = JSON.parse(rawOut) as unknown;
                    rawStructured = parsedJson;
                    if (isTaskPlanShape(parsedJson)) {
                        planStructured = parsedJson;
                    }
                    if (parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson)) {
                        structured = parsedJson as CodexStructuredResult;
                    }
                }
                catch {
                    rawStructured = rawOut;
                    structured = { summary: rawOut };
                }
            }
        }
        catch {
        }

        return {
            hadWorkProgress,
            outcome: {
                status: 'succeeded',
                exitCode: 0,
                codexSessionId,
                codexPid,
                processExitConfirmed: true,
                usedResume,
                structured,
                rawStructured,
                planStructured
            }
        };
    }
}
