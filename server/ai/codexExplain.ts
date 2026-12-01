import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { CodexAdapter } from '../agent/adapters/codex.js';
import { DEFAULT_CODEX_MODEL, DEFAULT_CODEX_REASONING_EFFORT, validateCodexModelName, type ConfigStore } from '../store/configStore.js';
import type { AiConfigInput, CodexReasoningEffort } from '../types.js';
import {
    analyzeBranchDiff, diffFileTextSchema, diffNarrativeSchema, diffPlainHighlightSchema, diffPlainSummarySchema, explainCodeDiff
} from './providers.js';

export const LOCAL_CODEX_NAME = 'Codex (本地只读 Agent)';
const codexBinary = () => process.env.BRANCH_LENS_CODEX_BIN || 'codex';
export function testCodexAgentConnection(binary = codexBinary()) {
    return new CodexAdapter(binary).detect();
}

interface CodexExplainOptions {
    model: string;
    effort: CodexReasoningEffort;
    binary?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    onStatus?: (msg: string) => void;
}

export async function codexExplainOptions(ai: AiConfigInput, store: ConfigStore): Promise<CodexExplainOptions> {
    const agent = await store.effectiveAgent();
    return {
        model: validateCodexModelName(ai.model?.trim() || agent.codexModel || DEFAULT_CODEX_MODEL),
        effort: agent.codexReasoningEffort ?? DEFAULT_CODEX_REASONING_EFFORT
    };
}

// 与任务复用同一 app-server 握手、超时和进程组回收路径，解读结果只在内存中传递。
function readOnlyRequest(repo: string, title: string, schema: z.ZodObject, options: CodexExplainOptions, signal?: AbortSignal) {
    return async (_ai: AiConfigInput, prompt: string): Promise<unknown> => {
        signal?.throwIfAborted();
        const adapter = new CodexAdapter(options.binary ?? codexBinary());
        const taskId = randomUUID();
        const run = adapter.run({
            taskId, threadName: '[枝镜解读] ' + title, worktreePath: repo,
            sandbox: 'read-only', enableMcp: false, model: options.model, reasoningEffort: options.effort,
            timeoutMs: options.timeoutMs ?? 60_000, cancelGraceMs: 500,
            prompt, images: [], outputSchema: z.toJSONSchema(schema)
        });
        const cancel = () => { void adapter.cancel(taskId).catch(() => {}); };
        signal?.addEventListener('abort', cancel, { once: true });
        try {
            const result = await run;
            signal?.throwIfAborted();
            if (result.status !== 'succeeded') throw new Error('本地 Codex 解读失败');
            return result.rawStructured;
        } finally {
            signal?.removeEventListener('abort', cancel);
        }
    };
}

export async function explainCodeDiffWithCodex(
    repo: string, targetRef: string, input: Parameters<typeof explainCodeDiff>[1], options: CodexExplainOptions
) {
    const schema = diffNarrativeSchema.extend({
        files: z.array(diffFileTextSchema),
        plainSummary: diffPlainSummarySchema.extend({
            highlights: z.array(diffPlainHighlightSchema.required()).max(5)
        })
    });
    options.signal?.throwIfAborted();
    options.onStatus?.('正在通过本机 Codex 解读代码…');
    const result = await explainCodeDiff({ provider: 'codex-agent' }, input,
        readOnlyRequest(repo, targetRef, schema, options, options.signal));
    options.onStatus?.('本机 Codex 讲解已生成，正在整理结果…');
    return result;
}

export function analyzeBranchDiffWithCodex(
    repo: string, input: Parameters<typeof analyzeBranchDiff>[1], options: CodexExplainOptions
) {
    const schema = z.object({ summary: z.string(), highlights: z.array(z.string()), tags: z.array(z.string()) });
    return analyzeBranchDiff({ provider: 'codex-agent' }, { ...input, baseScreenshot: null, targetScreenshot: null },
        readOnlyRequest(repo, input.branchLabel, schema, options));
}

export function synthesizeProjectChronicleWithCodex(repo: string, prompt: string, schema: z.ZodObject, options: CodexExplainOptions,
    signal?: AbortSignal) {
    return readOnlyRequest(repo, '项目开发历程', schema, options, signal)({ provider: 'codex-agent' }, prompt);
}
