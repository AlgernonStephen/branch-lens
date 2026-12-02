import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { terminateProcessTree, type TerminateProcessTreeOptions } from '../../core/processTree.js';
import { buildCodexMcpConfigArgs } from '../../mcp/codexArgs.js';
import { DEFAULT_CODEX_MODEL, DEFAULT_CODEX_REASONING_EFFORT } from '../../store/configStore.js';
import type { CodexSessionMode } from '../../types.js';
import { isSafeCodexId } from '../sessionBinding.js';
import { CodexAppServer } from './codexAppServer.js';
import { detectCliBinary, officialCliPaths, resolveCliBinary } from './binary.js';
import { parseAgentOutput } from './outputParser.js';
import { TASK_AGENT_META, type AgentAdapter, type AgentDetectResult as CodexDetectResult,
    type AgentRunOptions as CodexRunOptions, type AgentRunOutcome as CodexRunOutcome } from './types.js';

export type { AgentAdapterInput as AgentAdapter, AgentDetectResult as CodexDetectResult, AgentSandboxMode as CodexSandboxMode,
    AgentStructuredResult as CodexStructuredResult, AgentRunOptions as CodexRunOptions, AgentRunOutcome as CodexRunOutcome } from './types.js';

type ReadOnlyExplanationOptions = Omit<CodexRunOptions, 'schemaPath' | 'resultPath'> & {
    sandbox: 'read-only';
    enableMcp?: false;
    outputSchema: object;
    threadName: string;
};
type AppServerRunOptions = CodexRunOptions | ReadOnlyExplanationOptions;

interface ActiveCodexProcess {
    cancelled: boolean;
    stop?: () => Promise<Error | undefined>;
}

export interface CodexAdapterOptions {
    binary?: string;
    terminateOptions?: Omit<TerminateProcessTreeOptions, 'graceMs' | 'initialSignal'>;
}

export class CodexAdapter implements AgentAdapter {
    readonly id = 'codex' as const;
    readonly label = TASK_AGENT_META.codex.label;
    readonly docsUrl = TASK_AGENT_META.codex.docsUrl;
    readonly installCommand = TASK_AGENT_META.codex.installCommand;
    readonly capabilities = TASK_AGENT_META.codex.capabilities;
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
        return detectCliBinary(this.binary, this.binary === 'codex' ? officialCliPaths('codex') : []);
    }

    async cancel(taskId: string): Promise<boolean> {
        const proc = this.active.get(taskId);
        if (!proc)
            return false;
        proc.cancelled = true;
        const error = await proc.stop?.();
        if (error) throw error;
        return true;
    }

    async run(options: AppServerRunOptions): Promise<CodexRunOutcome> {
        const active: ActiveCodexProcess = { cancelled: false };
        this.active.set(options.taskId, active);
        try {
            let outputSchema: unknown;
            try {
                outputSchema = 'outputSchema' in options ? options.outputSchema : JSON.parse(await fs.readFile(options.schemaPath, 'utf8'));
            }
            catch (error) {
                return { status: 'failed', exitCode: null, processExitConfirmed: true, error: `读取 Codex 输出模式失败：${(error as Error).message}` };
            }

            const explicitAction = options.sessionAction;
            const session = isSafeCodexId(options.resumeSessionId) ? options.resumeSessionId : undefined;
            if (explicitAction && explicitAction !== 'new' && !session) {
                return {
                    status: 'failed',
                    exitCode: null,
                    processExitConfirmed: true,
                    usedSessionMode: explicitAction,
                    usedResume: explicitAction === 'resume',
                    error: '无效的 Codex 会话 ID'
                };
            }
            const action: CodexSessionMode = session ? (explicitAction ?? 'resume') : 'new';
            let fallbackReason: string | undefined;
            if (session) {
                const attempt = await this.executeOnce(options, active, outputSchema, action, session);
                if (!attempt.attachFailed || !attempt.outcome.processExitConfirmed || attempt.outcome.status !== 'failed'
                    || !options.fallbackPrompt || active.cancelled) return attempt.outcome;
                fallbackReason = attempt.outcome.error;
                const actionLabel = action === 'fork' ? '分叉' : '续接';
                await options.onEvent?.(
                    JSON.stringify({ type: `branch_lens.${action}_fallback`, reason: fallbackReason }),
                    { ts: new Date().toISOString(), kind: 'status', text: `无法${actionLabel} Codex 会话（${fallbackReason}），将新建会话并附上完整上下文` }
                );
            }

            const fresh = session && options.fallbackPrompt
                ? { ...options, sessionAction: 'new' as const, resumeSessionId: undefined, prompt: options.fallbackPrompt, images: options.fallbackImages ?? options.images }
                : options;
            const { outcome } = await this.executeOnce(fresh, active, outputSchema, 'new');
            return fallbackReason ? { ...outcome, fallbackReason } : outcome;
        }
        finally {
            this.active.delete(options.taskId);
        }
    }

    private async executeOnce(
        options: AppServerRunOptions, active: ActiveCodexProcess, outputSchema: unknown,
        action: CodexSessionMode, sessionId?: string
    ): Promise<{ outcome: CodexRunOutcome; attachFailed?: boolean }> {
        const repoPath = options.repoPath || options.worktreePath;
        const mcpArgs = options.enableMcp ? options.mcpConfigArgs ?? buildCodexMcpConfigArgs() : [];
        const binary = await resolveCliBinary(this.binary, this.binary === 'codex' ? officialCliPaths('codex') : []);
        if (!binary) return { outcome: { status: 'failed', exitCode: null, processExitConfirmed: true,
            error: '未检测到 codex 命令，请先安装 Codex CLI' } };
        if (active.cancelled) return { outcome: { status: 'cancelled', exitCode: null, processExitConfirmed: true } };
        const child = spawn(binary, ['app-server', ...mcpArgs, '--stdio'], {
            cwd: repoPath, shell: false, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe']
        });
        let eventError: Error | undefined;
        let queue = Promise.resolve();
        const enqueue = (fn: () => void | Promise<void>) => {
            queue = queue.then(fn).catch(error => { eventError ??= error; });
        };
        const pid = child.pid;
        if (pid !== undefined) enqueue(() => options.onPid?.(pid));
        const rpc = new CodexAppServer(child, (line, brief) => enqueue(() => options.onEvent?.(line, brief)));

        type Exit = { code: number | null; spawnError?: Error };
        let finish!: (exit: Exit) => void;
        const exited = new Promise<Exit>(resolve => { finish = resolve; });
        child.once('error', spawnError => finish({ code: null, spawnError }));
        child.once('close', code => finish({ code }));
        let termination: Promise<Error | undefined> | undefined;
        const graceMs = options.cancelGraceMs ?? 5000;
        const terminate = () => termination ??= terminateProcessTree(pid, {
            ...this.terminateOptions, initialSignal: 'SIGINT', graceMs
        }).then(() => undefined, (error: Error) => {
            // EPERM 时服务可能持续占用管道，解除读取等待并保留工作区。
            rpc.close();
            finish({ code: null });
            return error;
        });
        let shutdownTimer: NodeJS.Timeout | undefined;
        const scheduleTermination = () => shutdownTimer ??= setTimeout(() => { void terminate(); }, graceMs);
        const stop = () => {
            if (!shutdownTimer && !termination) {
                if (!rpc.interrupt()) {
                    rpc.close();
                    return terminate();
                }
                // 给服务机会持久化中断的轮次；无应答时照常终止整个进程组。
                scheduleTermination();
            }
            return exited.then(terminate);
        };
        active.stop = stop;
        // 服务退出后仍可能留下持有 stdio 的同组子进程，不能只等 close。
        child.once('exit', () => { void terminate(); });
        let protocolError: Error | undefined;
        child.stdin.on('error', error => {
            protocolError ??= error;
            rpc.close();
        });
        let stderrText = '';
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
            if (stderrText.length < 4000) stderrText += chunk.slice(0, 4000 - stderrText.length);
        });

        const timeoutMs = options.timeoutMs ?? 20 * 60 * 1000;
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            void stop();
        }, timeoutMs);
        timer.unref();

        const model = options.model ?? DEFAULT_CODEX_MODEL;
        let attaching = false;
        try {
            const effort = options.reasoningEffort ?? DEFAULT_CODEX_REASONING_EFFORT;
            await rpc.request('initialize', {
                clientInfo: { name: 'branch-lens', title: 'BranchLens', version: '0.1.0' }, capabilities: { experimentalApi: true }
            });
            rpc.initialized();
            const common = { model, sandbox: options.sandbox, approvalPolicy: 'never' };
            type ThreadResult = { thread: { id: string } };
            if (action === 'resume' && sessionId) {
                attaching = true;
                const { thread } = await rpc.request<ThreadResult>('thread/resume', { ...common, threadId: sessionId, cwd: options.worktreePath });
                attaching = false;
                rpc.threadId = thread.id;
            }
            else if (action === 'fork' && sessionId) {
                attaching = true;
                const { thread } = await rpc.request<ThreadResult>('thread/fork', {
                    ...common, threadId: sessionId, cwd: repoPath, ephemeral: false,
                    config: { model_reasoning_effort: effort }
                });
                attaching = false;
                if (!isSafeCodexId(thread?.id) || thread.id === sessionId) {
                    throw new Error('Codex 分叉未返回新的子会话 ID');
                }
                rpc.threadId = thread.id;
                enqueue(() => options.onSessionId?.(thread.id));
                await rpc.request('thread/name/set', { threadId: thread.id, name: 'threadName' in options ? options.threadName : `[枝镜] ${options.title || options.taskId}` });
            }
            else {
                const { thread } = await rpc.request<ThreadResult>('thread/start', {
                    ...common, cwd: repoPath, ephemeral: false,
                    config: { model_reasoning_effort: effort, ...('outputSchema' in options ? { mcp_servers: {} } : {}) }
                });
                rpc.threadId = thread.id;
                enqueue(() => options.onSessionId?.(thread.id));
                await rpc.request('thread/name/set', { threadId: thread.id, name: 'threadName' in options ? options.threadName : `[枝镜] ${options.title || options.taskId}` });
            }
            const sandboxPolicy = options.sandbox === 'read-only'
                ? { type: 'readOnly', networkAccess: false }
                : { type: 'workspaceWrite', writableRoots: [options.worktreePath], networkAccess: false };
            const { turn } = await rpc.request<{ turn: { id: string } }>('turn/start', {
                threadId: rpc.threadId, cwd: options.worktreePath, model, effort, approvalPolicy: 'never', sandboxPolicy, outputSchema,
                input: [{ type: 'text', text: options.prompt }, ...options.images.map(path => ({ type: 'localImage', path }))]
            });
            rpc.turnId = turn.id;
            await rpc.waitForCompletion();
        }
        catch (error) {
            protocolError ??= error as Error;
        }
        if (rpc.threadId && repoPath !== options.worktreePath && !active.cancelled && child.stdin.writable) {
            // turn/start 会将 threads.cwd 记为 worktree，先卸载内存中的线程才能归位到主仓库。
            try {
                await rpc.request('thread/unsubscribe', { threadId: rpc.threadId });
                await rpc.request('thread/resume', {
                    threadId: rpc.threadId, cwd: repoPath, model, sandbox: 'read-only', approvalPolicy: 'never'
                });
            }
            catch {}
        }
        child.stdin.end();
        const explanationComplete = 'outputSchema' in options && rpc.completed;
        if ('outputSchema' in options) {
            // 解读轮次结果已在内存中。服务可能因派生进程持有管道而不能自行退出。
            rpc.close();
            await terminate();
        } else {
            scheduleTermination();
        }
        const exit = await exited;
        clearTimeout(shutdownTimer);
        clearTimeout(timer);
        const terminationError = await terminate();
        active.stop = undefined;
        rpc.close();
        await queue;

        const outcome: CodexRunOutcome = {
            status: 'failed', exitCode: exit.code, agentPid: pid, agentSessionId: rpc.threadId,
            codexPid: pid, codexSessionId: rpc.threadId,
            usedResume: action === 'resume', usedSessionMode: action,
            processExitConfirmed: !terminationError
        };
        if (terminationError) {
            outcome.terminationFailed = true;
            outcome.status = active.cancelled ? 'cancelled' : 'failed';
            outcome.error = `终止 Codex 进程树失败，已保留临时工作区：${terminationError.message}`;
        }
        else if (active.cancelled) outcome.status = 'cancelled';
        else if (timedOut) outcome.error = `Codex 任务执行超时（超过 ${Math.max(1, Math.round(timeoutMs / 60000))} 分钟）`;
        else if (exit.spawnError) {
            outcome.error = (exit.spawnError as NodeJS.ErrnoException).code === 'ENOENT'
                ? '未检测到 codex 命令，请先安装 Codex CLI'
                : `启动 Codex 失败：${exit.spawnError.message}`;
        }
        else if (protocolError || (!explanationComplete && exit.code !== 0)) {
            outcome.error = `Codex 执行失败：${protocolError?.message ?? `退出码 ${exit.code}`}${stderrText.trim() ? `\n${stderrText.trim()}` : ''}`;
        }
        else if (eventError) outcome.error = `保存任务事件失败：${eventError.message}`;
        else {
            try {
                const text = rpc.finalMessage;
                if (text?.trim()) {
                    if ('resultPath' in options) {
                        await fs.writeFile(options.resultPath, text, 'utf8');
                        const mode = path.basename(options.schemaPath) === 'plan.schema.json' ? 'plan' : 'result';
                        Object.assign(outcome, parseAgentOutput(text, mode));
                    } else {
                        // 只读解读有独立的调用方 schema，原始 JSON 由该调用方校验。
                        try { outcome.rawStructured = JSON.parse(text); }
                        catch { outcome.rawStructured = text; }
                    }
                }
                else if ('resultPath' in options) {
                    // 追问复用 resultPath，仅有 MCP 完成意图的轮次不能沿用上轮结果。
                    await fs.rm(options.resultPath, { force: true });
                }
                outcome.status = 'succeeded';
            }
            catch (error) {
                outcome.error = `保存 Codex 结果失败：${(error as Error).message}`;
            }
        }
        return { outcome, attachFailed: attaching && !rpc.hadWorkProgress && !timedOut };
    }
}
