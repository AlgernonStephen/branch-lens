import { z } from 'zod';
import type { AgentRunOutcome } from './types.js';

export const TaskPlanSchema = z.strictObject({
    summary: z.string(),
    steps: z.array(z.strictObject({ regionId: z.number().int().nullable(), action: z.string(), detail: z.string() })),
    files: z.array(z.strictObject({ path: z.string(), change: z.enum(['modify', 'create', 'delete']) })),
    risks: z.array(z.string()), questions: z.array(z.string()), confidence: z.enum(['high', 'medium', 'low'])
});

export const AgentStructuredResultSchema = z.strictObject({
    summary: z.string(),
    changedFiles: z.array(z.string()).default([]),
    deviations: z.array(z.string()).default([]),
    checks: z.array(z.strictObject({ command: z.string(), passed: z.boolean(), output: z.string().nullable().default(null) })).default([]),
    needsHuman: z.string().nullable().default(null),
    notes: z.string().nullable().default(null)
});

type ParsedOutput = Pick<AgentRunOutcome, 'structured' | 'rawStructured' | 'planStructured'>;

function parseJson(text: string): unknown {
    try { return JSON.parse(text); }
    catch { return undefined; }
}

// 记录最后一个闭合对象的位置，字符串中的转义引号和大括号不参与配对。
function lastObject(text: string) {
    const starts: number[] = [];
    let quoted = false;
    let start = -1, end = 0;
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (quoted) {
            if (char === '\\') i++;
            else if (char === '"') quoted = false;
        } else if (char === '{') starts.push(i);
        else if (starts.length && char === '"') quoted = true;
        else if (starts.length && char === '}') {
            start = starts.pop()!;
            end = i + 1;
        }
    }
    return start < 0 ? undefined : text.slice(start, end);
}

function* candidates(input: unknown) {
    if (typeof input !== 'string') { yield input; return; }
    const direct = parseJson(input);
    if (direct !== undefined) { yield direct; return; }
    let fenced: string | undefined;
    for (const match of input.matchAll(/```([^\r\n`]*)\r?\n([\s\S]*?)```/g)) {
        if (/^(json)?$/i.test(match[1].trim())) fenced = match[2];
    }
    if (fenced !== undefined) yield parseJson(fenced);
    const object = lastObject(input);
    if (object !== undefined) yield parseJson(object);
}

export function parseAgentOutput(input: unknown, mode: 'plan' | 'result'): ParsedOutput {
    for (const rawStructured of candidates(input)) {
        if (mode === 'plan') {
            const plan = TaskPlanSchema.safeParse(rawStructured);
            if (plan.success) return { rawStructured, planStructured: plan.data, structured: { summary: plan.data.summary } };
        } else {
            const result = AgentStructuredResultSchema.safeParse(rawStructured);
            if (result.success) return { rawStructured, structured: result.data };
        }
    }
    let text: string;
    if (typeof input === 'string') text = input;
    else {
        try { text = JSON.stringify(input) ?? String(input); }
        catch { text = String(input); }
    }
    return { rawStructured: text, structured: { summary: text } };
}
