import type { ExecutionTrace, TraceSessionSummary } from '../../types.js';
import { excerpt } from '../conversationFiles.js';
import type { ConversationTurn } from './types.js';

export const fieldLimit = 16_000;
const credential = /\b(?:sk-ant-[a-z0-9_-]{16,}|sk-[a-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[a-z0-9-]{16,}|(?:ghp|gho|npm)_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|Bearer\s+[a-z0-9._~+\/-]{16,}={0,2})/gi;
const assignment = /(?<![\w.-])[\w.-]*(?:API[_-]?KEY|SECRET|TOKEN|PASSWORD)["']?\s*[:=]\s*(?:"(?:\\[^\r\n]|[^"\\\r\n]){8,}(?:"|\\?$)|'(?:\\[^\r\n]|[^'\\\r\n]){8,}(?:'|\\?$)|[^\s"',;}\]]{8,})/gi;
const encryptedField = /["']?\bencrypted_content["']?\s*[:=]\s*(?:"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|'(?:\\[\s\S]|[^'\\])*(?:'|\\?$)|[^\s,;}\]]+)/gi;

export function redactText(text: string) {
    return text.replace(encryptedField, '[REDACTED]').replace(assignment, '[REDACTED]').replace(credential, '[REDACTED]');
}

export function redactedExcerpt(value: unknown, limit: number) {
    return typeof value === 'string' ? excerpt(redactText(value), limit) : '';
}

export function traceText(value: unknown, limit = fieldLimit) {
    if (typeof value !== 'string') return;
    const text = value.slice(0, limit + 512);
    if (!text.trim()) return;
    return redactText(text).slice(0, limit);
}

// 新来源可直接返回 SQLite 摘要或结构化步骤。所有公开字符串共用相同的脱敏规则。
function redactFields<T extends object>(record: T): T {
    const result = { ...record };
    for (const key in result) {
        const value = result[key];
        if (typeof value === 'string') Object.assign(result, { [key]: redactText(value) });
    }
    return result;
}

export function sanitizeTurn(turn: ConversationTurn): ConversationTurn {
    return redactFields(turn);
}

export function sanitizeSummary(summary: TraceSessionSummary): TraceSessionSummary {
    return redactFields(summary);
}

export function sanitizeTrace(trace: ExecutionTrace): ExecutionTrace {
    return { ...redactFields(trace), steps: trace.steps.map(step => redactFields(step)) };
}
