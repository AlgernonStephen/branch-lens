import { promises as fs } from 'node:fs';
import path from 'node:path';
import { normalizeVerification, type AgentCapabilities, type AgentTask, type TaskKind, type TaskPlan } from '../types.js';
import { dataHome } from '../store/configStore.js';
import { CODEX_MCP_PROMPT_ADDON } from '../mcp/codexArgs.js';
import type { AgentRunOptions } from './adapters/types.js';
import { loadPromptTemplate, renderTemplate } from './prompts/loader.js';

const KIND_ADDONS: Record<TaskKind, string> = {
    'visual-fix': '',
    'code-change': '这是一个代码层面的改动任务。先通过搜索（rg）找出所有引用点，包括路由注册、导航菜单、i18n 文案、样式、测试、类型导出，在方案中逐条列出。删除代码时，要确认没有残留的 import 或引用，并保证 typecheck 和构建都能通过。',
    cleanup: '这是一个清理任务，涉及删除文件。方案阶段必须列出每一个要删除的文件，以及判断它“可以删”的依据（例如没有任何引用）。不确定的文件放进 questions，不要删除。',
    review: '对比当前目录（{{sourceRef}}）相对 {{baseRef}} 的改动，从视觉一致性、可访问性、响应式、性能这四个角度做审查，结合附图指出具体位置。不修改任何文件。'
};

export type ExecutionStage = 'plan' | 'direct' | 'execute' | 'follow-up';

export function formatPlanMarkdown(plan: TaskPlan | undefined, fallbackText?: string, agentLabel = 'Codex'): string {
    if (!plan) {
        return fallbackText?.trim() || `${agentLabel} 未输出结构化方案正文`;
    }
    const lines: string[] = [];
    lines.push(`## 方案概要`);
    lines.push(plan.summary || '（无概要）');
    if (plan.steps.length > 0) {
        lines.push('', '## 修改步骤');
        plan.steps.forEach((step, idx) => {
            const regionTag = step.regionId !== null && step.regionId !== undefined ? `[区域 ${step.regionId}] ` : '';
            lines.push(`${idx + 1}. **${regionTag}${step.action}**：${step.detail}`);
        });
    }
    if (plan.files.length > 0) {
        lines.push('', '## 计划涉及文件');
        for (const f of plan.files) {
            lines.push(`- \`${f.path}\`（${f.change}）`);
        }
    }
    if (plan.risks.length > 0) {
        lines.push('', '## 潜在风险');
        for (const r of plan.risks) {
            lines.push(`- ${r}`);
        }
    }
    if (plan.questions.length > 0) {
        lines.push('', '## 待确认问题');
        for (const q of plan.questions) {
            lines.push(`- ${q}`);
        }
    }
    lines.push('', `> 置信度：${plan.confidence}`);
    return lines.join('\n');
}

export async function existingImages(paths: string[] = []) {
    const existing: string[] = [];
    for (const image of paths) {
        try {
            await fs.access(image);
            existing.push(image);
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
    }
    return existing;
}

interface PromptInput {
    stage: ExecutionStage;
    task: AgentTask;
    contextMdPath: string;
    screenshots: string[];
    typecheckCommand: string;
    baseBranch: string;
    followUpMessage?: string;
    attachVerification?: boolean;
    enableMcp: boolean;
    capabilities: AgentCapabilities;
    agentLabel: string;
}

type TaskPrompt = Pick<AgentRunOptions, 'prompt' | 'images' | 'fallbackPrompt' | 'fallbackImages'>;

async function renderTaskPrompt(input: PromptInput): Promise<TaskPrompt> {
    const { stage, task, screenshots, contextMdPath, typecheckCommand } = input;
    const kindAddon = renderTemplate(KIND_ADDONS[task.kind], { sourceRef: task.sourceRef, baseRef: input.baseBranch });
    const scope = {
        contextPath: contextMdPath, typecheckCommand, hasImages: input.capabilities.imageAttachments && screenshots.length > 0,
        kindAddon, mcpAddon: input.capabilities.mcpInjection && input.enableMcp ? CODEX_MCP_PROMPT_ADDON : ''
    };
    if (stage === 'plan') {
        const template = await loadPromptTemplate('plan.prompt.md');
        return { prompt: renderTemplate(template, { ...scope, rejectFeedback: task.planRejectFeedback }), images: screenshots };
    }

    if (stage === 'follow-up') {
        const verification = normalizeVerification(task.verification);
        let passedText = '尚未验收';
        if (verification?.skipped) passedText = `已跳过（${verification.reason || verification.note}）`;
        else if (verification?.legacy) passedText = '历史视觉批注记录（旧版格式）';
        else if (verification) passedText = verification.passed ? '通过' : '未通过';
        const template = await loadPromptTemplate('followup.prompt.md');
        const prompt = renderTemplate(template, {
            ...scope, passedText, userMessage: input.followUpMessage,
            hitRegionsText: verification?.hitRegions.map(id => `区域 ${id}`).join('、') || '无',
            sideEffects: verification?.sideEffects.map(r => ({ ...r, diffRatioPct: (r.diffRatio * 100).toFixed(2) })),
            otherRoutes: verification?.otherRouteEffects?.map(r => r.route).join('、')
        });
        const key = verification?.annotation?.cacheKey;
        const images = input.attachVerification && key
            ? await existingImages(['base.png', 'target.png', 'diff.png'].map(name =>
                path.join(dataHome(), 'cache', task.repoHash, key, name)))
            : [];
        const fallbackPrompt = `请先阅读 ${contextMdPath} 了解原任务上下文（原始要求：${task.instruction}），然后按以下追问反馈继续在当前目录修改：\n\n${prompt}`;
        return { prompt, images, fallbackPrompt, fallbackImages: images.length ? images : screenshots };
    }

    const template = await loadPromptTemplate('execute.prompt.md');
    const full = renderTemplate(template, { ...scope, resumed: false, approvedPlan: task.editedPlan || task.plan || task.instruction });
    if (stage === 'execute' && (task.agentSessionId ?? task.codexSessionId)) {
        return {
            prompt: renderTemplate(template, { ...scope, resumed: true, hasImages: false, editedPlan: task.editedPlan }),
            images: [], fallbackPrompt: full, fallbackImages: screenshots
        };
    }
    return { prompt: full, images: screenshots };
}

export async function buildTaskPrompt(input: PromptInput): Promise<TaskPrompt> {
    const rendered = await renderTaskPrompt(input);
    const { capabilities, agentLabel } = input;
    const adapt = (prompt: string, images: string[]) => {
        if (!capabilities.imageAttachments) {
            const paths = [...new Set([...input.screenshots, ...images])];
            if (paths.length) prompt += `\n\n参考截图路径\n${paths.join('\n')}\n请结合 context.md 的 DOM 和红框上下文定位元素（${agentLabel} 使用路径引用）。`;
        }
        if (!capabilities.structuredSchema) {
            const fields = input.stage === 'plan'
                ? 'summary、steps（regionId、action、detail）、files（path、change 为 modify/create/delete）、risks、questions、confidence（high/medium/low）'
                : 'summary、changedFiles、deviations、checks（command、passed、output）、needsHuman、notes';
            prompt += `\n\n结构化 JSON 输出契约\n请包含 ${fields}，最后用单个 \`\`\`json 代码块输出完整 JSON 对象。`;
        }
        return prompt;
    };
    return {
        prompt: adapt(rendered.prompt, rendered.images),
        images: capabilities.imageAttachments ? rendered.images : [],
        ...(rendered.fallbackPrompt !== undefined && {
            fallbackPrompt: adapt(rendered.fallbackPrompt, rendered.fallbackImages ?? rendered.images),
            fallbackImages: capabilities.imageAttachments ? rendered.fallbackImages : []
        })
    };
}
