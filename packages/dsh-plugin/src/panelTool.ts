import { panelActions, type Navigate, type PanelInput, type PanelResult } from './runtime.js';

const actions = Object.keys(panelActions);
const stringFields = ['base', 'target', 'route', 'repo'] as const;

function readPanelInput(args: unknown): PanelInput {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('面板参数必须为对象');
    const input = args as Record<string, unknown>;
    if (typeof input.action !== 'string' || !actions.includes(input.action)) {
        throw new Error('面板操作仅支持 open、compare、backend_diff 或 chronicle');
    }
    for (const [key, value] of Object.entries(input)) {
        if (key === 'action') continue;
        if (!(stringFields as readonly string[]).includes(key) || typeof value !== 'string' || !value.trim()) {
            throw new Error(`无效的面板参数 ${key}`);
        }
    }
    return input as unknown as PanelInput;
}

export function panelTool(navigate: Navigate) {
    return {
        name: 'branch_lens_panel',
        description: '生成可点击的 BranchLens 面板链接，打开分支树、视觉对比、后端差异或开发历程。',
        parameters: {
            type: 'object',
            properties: {
                action: { type: 'string', enum: actions },
                base: { type: 'string', description: '本地基础分支名' },
                target: { type: 'string', description: '本地目标分支名或 __working__' },
                route: { type: 'string', description: '以 / 开头的站内路由' },
                repo: { type: 'string', description: '本机 Git 仓库路径' }
            },
            required: ['action'],
            additionalProperties: false
        },
        output: {
            schema: {
                type: 'object',
                properties: { url: { type: 'string' }, text: { type: 'string' } },
                required: ['url', 'text'],
                additionalProperties: false
            },
            render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: (value as PanelResult).text }]
        },
        execute: (args: unknown, exec: { signal: AbortSignal }) => navigate(readPanelInput(args), exec.signal)
    };
}

export type PanelTool = ReturnType<typeof panelTool>;
