import {
    ConversationLimitError, conversationLines, isoDate, traceReadLimits, unavailableConversation, type ConversationFile
} from '../agent/conversationFiles.js';
import { dshConversationLines, dshEventIndex, dshHeaderFrom, dshParentId, isDshHuman, type DshHeader } from '../agent/dshSessions.js';
import { isCodexInstruction } from '../agent/codexSessionTurns.js';
import type {
    ExecutionTrace, TraceLane, TraceSessionSummary, TraceStep, TraceStepKind, TraceTokenUsage
} from '../types.js';

export const traceStepLimit = 600;
const fieldLimit = 16_000;
const credential = /\b(?:sk-[a-z0-9_-]{16,}|(?:ghp|gho|npm)_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|Bearer\s+[a-z0-9._~+\/-]{16,}={0,2})/gi;
const assignment = /(?<![\w.-])[\w.-]*(?:API[_-]?KEY|SECRET|TOKEN|PASSWORD)["']?\s*[:=]\s*(?:"(?:\\[^\r\n]|[^"\\\r\n]){8,}(?:"|\\?$)|'(?:\\[^\r\n]|[^'\\\r\n]){8,}(?:'|\\?$)|[^\s"',;}\]]{8,})/gi;
const encryptedField = /["']?\bencrypted_content["']?\s*[:=]\s*(?:"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|'(?:\\[\s\S]|[^'\\])*(?:'|\\?$)|[^\s,;}\]]+)/gi;

export function traceText(value: unknown, limit = fieldLimit) {
    if (typeof value !== 'string') return;
    const text = value.slice(0, limit + 512);
    if (!text.trim()) return;
    return text.replace(encryptedField, '[REDACTED]').replace(assignment, '[REDACTED]').replace(credential, '[REDACTED]').slice(0, limit);
}

function contentText(value: unknown) {
    if (typeof value === 'string') return value;
    return Array.isArray(value) ? value.flatMap(item => {
        const text = item?.text ?? item?.content;
        return typeof text === 'string' ? [text] : [];
    }).join('\n') : undefined;
}

function valueText(value: unknown) {
    return typeof value === 'string' ? value : JSON.stringify(value, (key, entry) =>
        key.toLowerCase() === 'encrypted_content' ? undefined : entry);
}

function rawToolRecord(type: 'tool_call' | 'tool_result', callId: string | undefined, name: string | undefined, content?: string) {
    const meta = { type, callId: callId?.slice(0, 250), name };
    const payload = JSON.stringify({ ...meta, [type === 'tool_call' ? 'arguments' : 'output']: content });
    return payload.length <= fieldLimit ? payload : JSON.stringify(meta);
}

export const positiveIndex = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const duration = (start?: string, end?: string) => {
    if (!start || !end) return;
    const elapsed = Date.parse(end) - Date.parse(start);
    return elapsed >= 0 ? elapsed : undefined;
};

const tokenKeys = {
    inputTokens: 'input_tokens', outputTokens: 'output_tokens', cacheReadTokens: 'cached_input_tokens',
    cacheWriteTokens: 'cache_write_input_tokens', reasoningTokens: 'reasoning_output_tokens', totalTokens: 'total_tokens'
} as const;
const fields = Object.keys(tokenKeys) as (keyof TraceTokenUsage)[];

function usage(value: unknown) {
    if (!value || typeof value !== 'object') return;
    const source = value as Record<string, unknown>;
    const result: TraceTokenUsage = {};
    for (const field of fields) {
        const n = count(source[field] ?? source[tokenKeys[field]]);
        if (n !== undefined) result[field] = n;
    }
    return Object.keys(result).length ? result : undefined;
}

function usageDelta(total: TraceTokenUsage, previous: TraceTokenUsage) {
    const result: TraceTokenUsage = {};
    for (const field of fields) {
        const current = total[field], prior = previous[field];
        if (current !== undefined && prior !== undefined && current >= prior) result[field] = current - prior;
    }
    return fields.some(field => (result[field] ?? 0) > 0) ? result : undefined;
}

const lanes: Record<TraceStepKind, TraceLane> = {
    system: 'input', user: 'input', thinking: 'model', assistant: 'model',
    tool_call: 'tool', tool_result: 'tool', commit: 'model'
};
type StepInfo = Omit<Partial<TraceStep>, 'id' | 'turnIndex' | 'stepIndex' | 'offsetMs' | 'kind' | 'lane' | 'title'>;
type TraceIdentity = Pick<ExecutionTrace, 'source' | 'title' | 'sessionId' | 'taskId' | 'nodeId' | 'gitBranch'>;

export class TraceBuilder {
    private readonly steps: TraceStep[] = [];
    private readonly toolValues = new WeakMap<TraceStep, { value: unknown; failed?: boolean; recordedExit?: unknown }>();
    private readonly turns = new Set<number>();
    private sequence = 0;
    private stepIndex = 0;
    private start?: string;
    private end?: string;
    private last?: string;
    private calls = 0;
    private toolCalls = new Map<string, { startedAt?: string; toolName?: string }>();
    turn = 1;
    truncated = false;
    model?: string;
    title: string;

    constructor(private identity: TraceIdentity, start?: string, private readonly detail = true) {
        this.start = start;
        this.title = traceText(identity.title, 160) ?? '';
    }

    observe(time?: string) {
        if (!time) return;
        if (!this.start || time < this.start) this.start = time;
        if (!this.last || time > this.last) this.last = time;
    }

    begin(index: number, time?: string) {
        this.turn = index;
        this.stepIndex = 0;
        this.turns.add(index);
        this.end = undefined;
        this.observe(time);
    }

    finish(time?: string) {
        this.end = time;
        this.observe(time);
    }

    modelCall() { this.calls++; }

    add(kind: TraceStepKind, title: string, time?: string, info: StepInfo = {}) {
        this.observe(time);
        if (kind !== 'system') this.turns.add(this.turn);
        if (kind === 'user' && !this.title) this.title = traceText(info.previewText, 160) ?? '';
        if (!this.detail) return;
        const step: TraceStep = {
            id: String(++this.sequence), turnIndex: this.turn, stepIndex: ++this.stepIndex,
            lane: lanes[kind], kind, title, startedAt: time, offsetMs: 0, status: 'ok', ...info
        };
        if (this.sequence > traceStepLimit) this.truncated = true;
        this.steps[(this.sequence - 1) % traceStepLimit] = step;
        return step;
    }

    toolCall(idValue: unknown, nameValue: unknown, arg: unknown, at?: string) {
        if (!this.detail) return this.add('tool_call', '工具调用', at);
        const id = typeof idValue === 'string' ? idValue : undefined;
        const name = typeof nameValue === 'string' ? nameValue : undefined;
        if (id) this.toolCalls.set(id, { startedAt: at, toolName: name });
        const step = this.add('tool_call', '工具调用', at, { toolCallId: id, toolName: name, status: 'unknown' })!;
        this.toolValues.set(step, { value: arg });
        return step;
    }

    toolResult(idValue: unknown, output: unknown, at?: string, failed = false, recordedExit?: unknown) {
        if (!this.detail) return this.add('tool_result', '工具结果', at);
        const id = typeof idValue === 'string' ? idValue : undefined;
        const call = id ? this.toolCalls.get(id) : undefined;
        if (id) this.toolCalls.delete(id);
        const step = this.add('tool_result', '工具结果', call?.startedAt ?? at, {
            toolCallId: id, toolName: call?.toolName, endedAt: at, durationMs: duration(call?.startedAt, at)
        })!;
        this.toolValues.set(step, { value: output, failed, recordedExit });
        return step;
    }

    private formatStep(raw: TraceStep): TraceStep {
        const step = { ...raw };
        const tool = this.toolValues.get(raw);
        step.title = traceText(step.title, 160) ?? step.title;
        step.model = traceText(step.model, 160);
        step.toolName = traceText(step.toolName, tool ? 160 : fieldLimit);
        for (const key of ['summary', 'previewText', 'thinkingText', 'toolCallId', 'toolArgs', 'toolOutput', 'rawPayload'] as const) {
            step[key] = traceText(step[key]);
        }
        if (tool && step.kind === 'tool_call') {
            step.title = step.toolName ?? step.title;
            step.toolArgs = traceText(valueText(tool.value));
            step.rawPayload = rawToolRecord(step.kind, step.toolCallId, step.toolName, step.toolArgs);
        } else if (tool && step.kind === 'tool_result') {
            if (step.toolName) step.title = `${step.toolName} 执行结果`.slice(0, 160);
            const text = valueText(tool.value);
            const code = /\b(?:exit code|Process exited with code)\s*:?\s*(-?\d+)\b/i.exec(text ?? '')?.[1];
            const parsed = typeof tool.recordedExit === 'number' ? tool.recordedExit : code && Number(code);
            step.exitCode = typeof parsed === 'number' && Number.isSafeInteger(parsed) ? parsed : undefined;
            step.status = tool.failed || (step.exitCode !== undefined && step.exitCode !== 0) ? 'error' : 'ok';
            step.toolOutput = traceText(text);
            step.rawPayload = rawToolRecord(step.kind, step.toolCallId, step.toolName, step.toolOutput);
        }
        return step;
    }

    metadata(updatedAt?: string): TraceSessionSummary {
        return {
            id: this.identity.sessionId ?? this.identity.taskId ?? this.identity.nodeId!,
            source: this.identity.source, title: this.title || (this.identity.source === 'dsh' ? 'DSH 对话' : 'Codex 对话'),
            startedAt: this.start, updatedAt: this.last ?? updatedAt ?? this.start, turnCount: this.turns.size,
            model: traceText(this.model, 160), gitBranch: traceText(this.identity.gitBranch, 250), taskId: this.identity.taskId
        };
    }

    build(): ExecutionTrace {
        const meta = this.metadata();
        const first = this.sequence > traceStepLimit ? this.sequence % traceStepLimit : 0;
        const steps = Array.from({ length: this.steps.length }, (_, index) =>
            this.formatStep(this.steps[(first + index) % traceStepLimit]));
        const local = this.identity.source === 'dsh' || this.identity.source === 'codex';
        let startedAt = local ? undefined : this.start;
        let endedAt = local ? undefined : this.end;
        if (local) {
            for (const step of steps) {
                if (step.startedAt && (!startedAt || step.startedAt < startedAt)) startedAt = step.startedAt;
                endedAt = step.endedAt ?? step.startedAt ?? endedAt;
            }
        }
        const tokens: TraceTokenUsage = {};
        let ttft = 0, speed = 0, ttftCount = 0, speedCount = 0, errors = 0, tools = 0;
        for (const step of steps) {
            step.offsetMs = duration(startedAt, step.startedAt) ?? 0;
            if (step.kind === 'tool_call') tools++;
            if (step.status === 'error') errors++;
            if (step.ttftMs !== undefined) { ttft += step.ttftMs; ttftCount++; }
            if (step.tps !== undefined) { speed += step.tps; speedCount++; }
            for (const field of fields) {
                const value = step.tokens?.[field];
                if (value !== undefined) tokens[field] = (tokens[field] ?? 0) + value;
            }
        }
        return {
            ...this.identity, id: `${this.identity.source}:${meta.id}`, title: meta.title, model: meta.model,
            startedAt, endedAt, gitBranch: meta.gitBranch,
            truncated: this.truncated || undefined, steps,
            summary: {
                turnCount: meta.turnCount, stepCount: steps.length, callCount: this.calls, toolCallCount: tools,
                errorCount: errors, totalDurationMs: duration(startedAt, endedAt),
                tokens: Object.keys(tokens).length ? tokens : undefined, avgTtftMs: ttftCount ? ttft / ttftCount : undefined,
                avgTps: speedCount ? speed / speedCount : undefined
            }
        };
    }
}

interface DshLog {
    type: string;
    seq?: number;
    time?: string | number;
    timestamp?: string | number;
    ts?: string | number;
    data?: {
        turn?: number;
        step?: number;
        timestamp?: string | number;
        source?: { kind?: string } | string;
        title?: string;
        content?: unknown;
        text?: string;
        message?: { content?: unknown; text?: string; toolCallId?: string; isError?: boolean } | string;
        usage?: unknown;
        events?: DshStreamEvent[];
        stream?: DshStreamEvent[];
        header?: { config?: { model?: string } };
        model?: string;
        callId?: string;
        name?: string;
        arguments?: unknown;
        reason?: string | { kind?: string };
        meta?: { exitCode?: number; isError?: boolean };
    };
}

interface DshStreamEvent {
    type?: string;
    time?: string | number;
    time0?: number;
    chunk?: DshStreamEvent;
    usage?: unknown;
    reason?: string | { kind?: string };
    replayState?: { response?: { model?: string } };
}

const dshFailed = (reason: DshStreamEvent['reason']) =>
    ['error', 'failed'].includes(typeof reason === 'string' ? reason : reason?.kind ?? '');

function dshStream(data: NonNullable<DshLog['data']>) {
    let tokens = usage(data.usage);
    let first: string | undefined, finish: string | undefined, model: string | undefined;
    let failed = false;
    const events = Array.isArray(data.events) ? data.events : Array.isArray(data.stream) ? data.stream : [];
    for (const event of events) {
        const chunk = event?.chunk ?? event;
        const time = isoDate(event?.time ?? chunk?.time ?? event?.time0 ?? chunk?.time0);
        if (chunk?.type === 'usage') tokens = usage(chunk.usage) ?? tokens;
        else if (chunk?.type === 'finish') {
            finish = time;
            model = chunk.replayState?.response?.model;
            failed = dshFailed(chunk.reason);
        } else if (time && /^(?:block-start|block_start|token|\w+[-_](?:chunks|delta))$/.test(chunk?.type ?? '')) {
            if (!first || time < first) first = time;
        }
    }
    return { tokens, first, finish, model, failed };
}

function dshParser(builder: TraceBuilder) {
    const turnByEvent = new Map<number, number>();
    let turn = 0, prompted = false, turnOpen = false;
    let stepStart: string | undefined, requestStart: string | undefined, response: TraceStep | undefined;
    let userTitle = builder.title;

    return {
        turnByEvent,
        accept(record: DshLog, eventIndex: number) {
            const data = record.data ?? {};
            const at = isoDate(record.time ?? record.timestamp ?? record.ts ?? data.timestamp);
            if (record.type === 'session/title' && typeof data.title === 'string') {
                userTitle = traceText(data.title, 160) ?? userTitle;
                builder.title = userTitle;
            }
            if (record.type === 'turn/start') {
                const index = positiveIndex(data.turn) ? data.turn : turn + 1;
                // 旧日志有时先写用户输入，再写对应的 turn/start。
                if (turn !== index || !prompted) builder.begin(index, at);
                turn = index;
                turnOpen = true;
                prompted = false;
                requestStart = stepStart = undefined;
                response = undefined;
                return;
            }

            const message = data.message;
            const body = typeof message === 'string' ? message : message?.content ?? message?.text ?? data.content ?? data.text;
            switch (record.type) {
                case 'model/selection':
                case 'request/context':
                case 'request/header': {
                    builder.model = traceText(data.header?.config?.model ?? data.model, 160) ?? builder.model;
                    if (record.type === 'request/header') requestStart = at;
                    break;
                }
                case 'step/start':
                    stepStart = at;
                    response = undefined;
                    break;
                case 'step/end':
                    if (response && !response.endedAt && at) {
                        response.endedAt = at;
                        response.durationMs = duration(response.startedAt, at);
                    }
                    requestStart = stepStart = undefined;
                    break;
                case 'turn/end':
                    if (dshFailed(data.reason)) {
                        if (response) response.status = 'error';
                        else builder.add('assistant', '模型执行出错', at, { status: 'error', model: builder.model });
                    }
                    builder.finish(at);
                    turnOpen = false;
                    break;
                case 'system/message':
                    builder.add('system', '系统消息', at, { previewText: contentText(body) });
                    break;
                case 'user/message': {
                    const source = typeof data.source === 'string' ? data.source : data.source?.kind;
                    if (!isDshHuman(source)) break;
                    if (!turnOpen && (prompted || !turn)) builder.begin(++turn, at);
                    prompted = true;
                    turnByEvent.set(eventIndex, builder.turn);
                    builder.add('user', '用户输入', at, { previewText: contentText(body) });
                    break;
                }
                case 'assistant/message': {
                    const { tokens, first, finish, model, failed } = dshStream(data);
                    builder.model = traceText(model, 160) ?? builder.model;
                    const start = requestStart ?? stepStart;
                    const thinking = Array.isArray(body) ? contentText(body.filter(part => part?.type === 'reasoning')) : undefined;
                    const preview = Array.isArray(body) ? contentText(body.filter(part => part?.type === 'text')) : contentText(body);
                    if (thinking) builder.add('thinking', '模型思考', first ?? at, { thinkingText: thinking, model: builder.model });
                    const generationMs = duration(first, finish);
                    const end = finish ?? (start ? at : undefined);
                    response = builder.add('assistant', '模型响应', start ?? (finish ? first : undefined) ?? at, {
                        previewText: preview, model: builder.model, endedAt: end, durationMs: duration(start, end), tokens,
                        status: failed ? 'error' : 'ok',
                        ttftMs: duration(start, first), generationMs,
                        tps: generationMs && tokens?.outputTokens !== undefined ? tokens.outputTokens * 1000 / generationMs : undefined
                    });
                    builder.modelCall();
                    break;
                }
                case 'tool/call':
                    builder.toolCall(data.callId, data.name, data.arguments, at);
                    break;
                case 'tool/result': {
                    const result = typeof message === 'object' ? message : undefined;
                    builder.toolResult(result?.toolCallId ?? data.callId, contentText(body) ?? body, at,
                        !!(result?.isError || data.meta?.isError), data.meta?.exitCode);
                    break;
                }
            }
        }
    };
}

interface CodexRecord {
    type: string;
    timestamp?: string;
    payload?: {
        id?: string;
        cwd?: string;
        type?: string;
        role?: string;
        model?: string;
        content?: unknown;
        message?: string;
        summary?: unknown;
        encrypted_content?: unknown;
        call_id?: string;
        name?: string;
        input?: unknown;
        arguments?: unknown;
        action?: unknown;
        output?: unknown;
        status?: string;
        duration_ms?: number;
        time_to_first_token_ms?: number;
        info?: { last_token_usage?: unknown; total_token_usage?: unknown };
    };
}

function codexParser(builder: TraceBuilder) {
    let turn = 0, prompted = false, inTask = false;
    let turnStart: string | undefined;
    let priorMessage: { key: string; channel: string } | undefined;
    let currentModelStep: TraceStep | undefined;
    let pendingCall = false;
    let previousTotal: TraceTokenUsage | undefined;

    function closeCall(tokens?: TraceTokenUsage, at?: string) {
        if (pendingCall || tokens) builder.modelCall();
        if (tokens) {
            const target = currentModelStep ?? builder.add('assistant', '模型用量', at, { model: builder.model });
            if (target) target.tokens = tokens;
        }
        pendingCall = false;
        currentModelStep = undefined;
    }

    function message(role: string, value: unknown, channel: string, at?: string) {
        const text = typeof value === 'string' ? value : contentText(role === 'user' && Array.isArray(value) ?
            value.filter(part => typeof part?.text !== 'string' || !isCodexInstruction(part.text)) : value);
        if (!text || (role === 'user' && isCodexInstruction(text))) return;
        const key = `${role}:${text.trim()}`;
        if (priorMessage?.key === key && priorMessage.channel !== channel) return;
        priorMessage = { key, channel };
        if (role === 'user') {
            if (!turn || (prompted && !inTask)) {
                closeCall();
                builder.begin(++turn, at);
            }
            prompted = true;
            builder.add('user', '用户输入', at, { previewText: text });
        } else if (role === 'system' || role === 'developer') {
            builder.add('system', role === 'system' ? '系统消息' : '开发者消息', at, { previewText: text });
        } else if (role === 'assistant') {
            currentModelStep = builder.add('assistant', '模型回复', at, { previewText: text, model: builder.model });
            pendingCall = true;
        }
    }

    return {
        accept(record: CodexRecord) {
            const { type, payload } = record;
            if (!payload) return;
            const at = isoDate(record.timestamp);
            if (type === 'turn_context') builder.model = traceText(payload.model, 160) ?? builder.model;
            if (type === 'event_msg') {
                switch (payload.type) {
                    case 'task_started':
                        closeCall();
                        builder.begin(++turn, at);
                        turnStart = at;
                        prompted = false;
                        inTask = true;
                        priorMessage = undefined;
                        break;
                    case 'task_complete': {
                        const durationMs = count(payload.duration_ms);
                        const ttftMs = count(payload.time_to_first_token_ms);
                        if (durationMs !== undefined || ttftMs !== undefined) {
                            builder.add('assistant', '轮次完成', turnStart, { endedAt: at, durationMs, ttftMs });
                        }
                        closeCall();
                        builder.finish(at);
                        inTask = false;
                        break;
                    }
                    case 'turn_aborted':
                        closeCall();
                        builder.finish(at);
                        inTask = false;
                        break;
                    case 'user_message': message('user', payload.message, type, at); break;
                    case 'agent_message': message('assistant', payload.message, type, at); break;
                    case 'token_count': {
                        const total = usage(payload.info?.total_token_usage);
                        if (total && previousTotal && fields.every(key => total[key] === previousTotal?.[key])) break;
                        const tokens = usage(payload.info?.last_token_usage) ??
                            (total && previousTotal ? usageDelta(total, previousTotal) : total);
                        previousTotal = total ?? previousTotal;
                        if (tokens) closeCall(tokens, at);
                        break;
                    }
                }
            } else if (type === 'response_item') {
                switch (payload.type) {
                    case 'message': message(payload.role ?? '', payload.content, type, at); break;
                    case 'reasoning': {
                        const text = contentText(payload.summary) ||
                            (payload.encrypted_content ? '加密思考内容' : undefined);
                        currentModelStep = builder.add('thinking', '模型思考', at, { thinkingText: text, model: builder.model });
                        pendingCall = true;
                        break;
                    }
                    case 'custom_tool_call':
                    case 'function_call':
                    case 'local_shell_call':
                        pendingCall = true;
                        builder.toolCall(payload.call_id ?? payload.id, payload.name ?? (payload.type === 'local_shell_call' ? '本地命令' : undefined),
                            payload.input ?? payload.arguments ?? payload.action, at);
                        break;
                    case 'custom_tool_call_output':
                    case 'function_call_output':
                        builder.toolResult(payload.call_id, payload.output, at, payload.status === 'failed');
                        break;
                }
            }
        },
        finish: () => closeCall()
    };
}

type LocalFile = { info: ConversationFile } & (
    { source: 'dsh'; session: DshHeader } |
    { source: 'codex'; session: { id: string; cwd: string; title?: string; createdAt?: string; gitBranch?: string } }
);

export async function readLocalTrace({ info, source, session }: LocalFile, detail: boolean) {
    const isDsh = source === 'dsh';
    const builder = new TraceBuilder({
        source, title: session.title ?? '', sessionId: session.id, gitBranch: session.gitBranch
    }, isoDate(session.createdAt), detail);
    const parser = isDsh ? dshParser(builder) : undefined;
    const codex = isDsh ? undefined : codexParser(builder);
    const inherited = isDsh && dshParentId(session) ? session.inheritedEventCount ?? 0 : 0;
    let row = -1;
    let verified = false;
    try {
        const lines = isDsh ? dshConversationLines(info, true) : conversationLines(info, traceReadLimits);
        for await (const { text, terminated } of lines) {
            if (!text.trim()) continue;
            row++;
            let record;
            try { record = JSON.parse(text); }
            catch (error) {
                if (!terminated && error instanceof SyntaxError) break;
                throw error;
            }
            if (row === 0) {
                const header = isDsh ? dshHeaderFrom(record, info.file) : record?.type === 'session_meta' ? record.payload : undefined;
                if (header?.id !== session.id || header.cwd !== session.cwd) return;
                verified = true;
            } else if (record && typeof record === 'object') {
                if (parser) {
                    const index = dshEventIndex(record, row);
                    if (index > inherited) parser.accept(record, index);
                }
                else codex?.accept(record);
            }
        }
    } catch (error) {
        if (!unavailableConversation(error)) throw error;
        if (!(error instanceof ConversationLimitError) && (error as NodeJS.ErrnoException).code !== 'ERR_BUFFER_TOO_LARGE') return;
        builder.truncated = true;
    }
    if (!verified) return;
    codex?.finish();
    const meta = builder.metadata(new Date(info.mtimeMs).toISOString());
    return { meta, trace: detail ? builder.build() : undefined, turnByEvent: parser?.turnByEvent };
}
