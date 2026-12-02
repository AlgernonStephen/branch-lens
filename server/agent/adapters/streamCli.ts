import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AgentEventBrief, CodexSessionMode, TaskAgentId } from '../../types.js';
import { redactText } from '../providers/redact.js';
import { isSafeCodexId } from '../sessionBinding.js';
import { cancelCliProcess, detectCliBinary, officialCliPaths, resolveCliBinary, runCliProcess, type CliProcessOptions } from './binary.js';
import { parseAgentOutput } from './outputParser.js';
import { TASK_AGENT_META, type AgentAdapter, type AgentRunOptions, type AgentRunOutcome } from './types.js';

export interface StreamCliOptions {
    binary?: string;
    terminateOptions?: CliProcessOptions['terminateOptions'];
}

type ActiveRun = { cancelled: boolean };
export type CliSession = { action: CodexSessionMode; id?: string };
export type EmitCliEvent = (kind: AgentEventBrief['kind'], text: string) => void | Promise<void>;
type ToolKind = 'command' | 'file_change' | 'status';

export function cliText(value: unknown): string | undefined {
    return typeof value === 'string' && value.length ? value : undefined;
}

export function cliError(value: unknown): string | undefined {
    const error = value as { message?: unknown; name?: unknown; data?: { message?: unknown } } | undefined;
    return cliText(value) ?? cliText(error?.data?.message) ?? cliText(error?.message) ?? cliText(error?.name);
}

export const failedCliRun = (error: string): AgentRunOutcome =>
    ({ status: 'failed', exitCode: null, processExitConfirmed: true, error: redactText(error) });

export class CliStream {
    sessionId?: string;
    hadProgress = false;
    text = '';
    result?: unknown;
    protocolError?: string;
    interrupted = false;

    constructor(private readonly options: AgentRunOptions, private readonly forkParent?: string) {}

    async session(value: unknown) {
        if (this.sessionId || !isSafeCodexId(value) || value === this.forkParent) return;
        this.sessionId = value;
        await this.options.onSessionId?.(value);
    }

    message(emit: EmitCliEvent, text: string, append = true) {
        this.hadProgress = true;
        this.text = append ? this.text + text : text;
        return emit('message', text);
    }

    tool(emit: EmitCliEvent, kind: ToolKind, tool: string, detail?: string) {
        this.hadProgress = true;
        const label = kind === 'command' ? '执行命令' : kind === 'file_change' ? '文件改动' : '调用工具';
        return emit(kind, `${label}：${detail ?? tool}`);
    }
}

export abstract class StreamCliAdapter<Event extends object, Id extends Exclude<TaskAgentId, 'codex'>> implements AgentAdapter {
    readonly label;
    readonly docsUrl;
    readonly installCommand;
    readonly capabilities;
    private readonly binary: string;
    private readonly fallbackPaths: string[];
    private readonly active = new Map<string, ActiveRun>();

    protected constructor(readonly id: Id, command: string, private readonly config: StreamCliOptions,
        extraPaths: string[] = []) {
        const meta = TASK_AGENT_META[id];
        this.label = meta.label;
        this.docsUrl = meta.docsUrl;
        this.installCommand = meta.installCommand;
        this.capabilities = meta.capabilities;
        this.binary = config.binary ?? command;
        this.fallbackPaths = this.binary === command ? [...extraPaths, ...officialCliPaths(command)] : [];
    }

    detect() {
        return detectCliBinary(this.binary, this.fallbackPaths);
    }

    async cancel(taskId: string) {
        const active = this.active.get(taskId);
        if (!active) return false;
        active.cancelled = true;
        await cancelCliProcess(taskId);
        return true;
    }

    protected abstract args(options: AgentRunOptions, session: CliSession): string[] | Promise<string[]>;
    protected abstract consume(event: Event, stream: CliStream, emit: EmitCliEvent): void | Promise<void>;

    async run(options: AgentRunOptions): Promise<AgentRunOutcome> {
        const action = options.sessionAction ?? (options.resumeSessionId ? 'resume' : 'new');
        const id = action === 'new' ? undefined : options.resumeSessionId;
        if (action !== 'new' && !isSafeCodexId(id)) return failedCliRun(`无效的 ${this.label} 会话 ID`);
        if (action === 'fork' && !this.capabilities.forkSession) return failedCliRun(`${this.label} 不支持分叉会话`);

        const active = { cancelled: false };
        this.active.set(options.taskId, active);
        try {
            const binary = await resolveCliBinary(this.binary, this.fallbackPaths);
            if (!binary) return failedCliRun(`未检测到 ${this.label} 命令，请先安装`);
            const attempt = await this.runOnce(binary, options, { action, id }, active);
            if (!id || !options.fallbackPrompt || !attempt.canRetry || active.cancelled) return attempt.outcome;

            const fallbackReason = attempt.outcome.error!;
            await options.onEvent?.(JSON.stringify({ type: `branch_lens.${action}_fallback`, reason: fallbackReason }), {
                ts: new Date().toISOString(), kind: 'status',
                text: `无法${action === 'fork' ? '分叉' : '续接'} ${this.label} 会话（${fallbackReason}），将新建会话并附上完整上下文`
            });
            const fresh = await this.runOnce(binary, {
                ...options, prompt: options.fallbackPrompt, images: options.fallbackImages ?? options.images
            }, { action: 'new' }, active);
            return { ...fresh.outcome, fallbackReason };
        } finally {
            this.active.delete(options.taskId);
        }
    }

    private async runOnce(binary: string, options: AgentRunOptions, session: CliSession, active: ActiveRun)
        : Promise<{ outcome: AgentRunOutcome; canRetry?: boolean }> {
        let args: string[];
        try {
            args = await this.args(options, session);
        } catch (error) {
            return { outcome: failedCliRun(`准备 ${this.label} 任务参数失败：${(error as Error).message}`) };
        }
        if (active.cancelled) return { outcome: { status: 'cancelled', exitCode: null, processExitConfirmed: true } };

        const stream = new CliStream(options, session.action === 'fork' ? session.id : undefined);
        const process = await runCliProcess({
            taskId: options.taskId, timeoutMs: options.timeoutMs, cancelGraceMs: options.cancelGraceMs, onPid: options.onPid,
            binary, args, cwd: options.worktreePath, label: this.label, terminateOptions: this.config.terminateOptions,
            onLine: line => {
                let event: Event;
                try { event = JSON.parse(line); }
                catch { return; } // CLI 启动提示等非 NDJSON 行。
                if (!event || typeof event !== 'object') return;
                return this.consume(event, stream, (kind, text) => options.onEvent?.(line, {
                    ts: new Date().toISOString(), kind, text
                }));
            }
        });
        const { failureKind, ...result } = process;
        const outcome: AgentRunOutcome = {
            ...result, agentSessionId: stream.sessionId, usedResume: session.action === 'resume', usedSessionMode: session.action
        };
        if (outcome.error) outcome.error = redactText(outcome.error);
        if (!result.processExitConfirmed) return { outcome };
        if (active.cancelled || (stream.interrupted && (!failureKind || failureKind === 'exit'))) {
            return { outcome: { ...outcome, status: 'cancelled', error: undefined } };
        }
        if (failureKind && failureKind !== 'exit') return { outcome };
        const forkMissing = session.action === 'fork' && !stream.sessionId;
        if (stream.protocolError || forkMissing || result.status === 'failed') {
            const error = stream.protocolError || result.error || `${this.label} 分叉未返回新的子会话 ID`;
            return {
                outcome: { ...outcome, status: 'failed', error: redactText(error) },
                canRetry: !stream.hadProgress
            };
        }

        try {
            const output = stream.result ?? stream.text;
            const text = typeof output === 'string' ? output : JSON.stringify(output);
            if (!text.trim()) {
                await rm(options.resultPath, { force: true });
                return { outcome };
            }
            await writeFile(options.resultPath, text, 'utf8');
            const mode = path.basename(options.schemaPath).includes('plan.schema.json') ? 'plan' : 'result';
            return { outcome: { ...outcome, ...parseAgentOutput(output, mode) } };
        } catch (error) {
            return { outcome: { ...outcome, status: 'failed', error: redactText(`保存 ${this.label} 结果失败：${(error as Error).message}`) } };
        }
    }
}
