import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { reportToolSchema } from '../store/branchReportStore.js';
import { chronicleToolSchema, parseChronicleInput } from '../store/chronicleStore.js';
import { validateTaskId } from '../agent/taskStore.js';
import { validateBranchRef } from '../git/hygiene.js';
import type { AgentEventBrief, AgentTask, AnnotatedRegion, AnnotationResult, StoredAgentChronicle } from '../types.js';
import { APP_VERSION } from '../version.js';
import { BranchLensMcpClient, type McpHttpClientOptions } from './client.js';

/**
 * 严格遵循 docs/plan/PROMPT_DRAFTS.md B7 节的 MCP 工具文案。
 */
export const MCP_TOOL_DESCRIPTIONS = {
    submit_project_chronicle: '提交项目开发历程，可提供 Markdown 或阶段和节点条目。用分支名或提交 SHA 挂接 Git 证据。',
    submit_branch_report: '提交指定分支的开发说明。可提供 Markdown 或结构化业务变化、契约、风险与验收要点，枝镜按提交版本校验鲜度。',
    list_tasks: '列出 BranchLens 中的 Agent 任务。可以按状态过滤（例如 `awaiting`、`running`）。用于查看用户在可视化界面中给你派了哪些任务。',
    get_task: '获取单个任务的完整上下文：用户指令、视觉批注区域、点选的元素及源码位置、截图（以图片形式返回）。开始处理任务前**必须先调用**。',
    get_annotation: '获取某次视觉批注的详细结果：每个差异区域的位置、类别、改前改后描述、相关文件。',
    capture_preview: '在 BranchLens 中启动指定分支或任务工作区的预览，并对指定路由截图。**修改样式或布局后调用它来亲眼确认效果**，不要凭空猜测。',
    compare_visual: '对两个分支（或源分支和任务工作区）在同一路由做像素级视觉对比，返回差异区域列表和差异图。可以用来自查是否引入了非预期的视觉变化。',
    report_progress: '向 BranchLens 界面汇报阶段性进度（一句中文），用户会实时看到。',
    complete_task: '标记任务完成并提交中文总结。BranchLens 随后会自动做视觉验收。如果需要用户做决定，填写 `needsHuman`。'
} as const;

const TASK_STATUS_VALUES = [
    'draft',
    'planning',
    'awaiting',
    'running',
    'committing',
    'verifying',
    'done',
    'failed',
    'cancelled',
    'interrupted',
    'accepting',
    'accepted',
    'rejecting',
    'rejected'
] as const;

const ViewportSchema = z.object({
    width: z.number().int().min(100).max(4096),
    height: z.number().int().min(100).max(4096)
});

function validateRefParam(ref: string): string {
    const trimmed = ref.trim();
    if (trimmed === '__working__') {
        return trimmed;
    }
    if (trimmed.startsWith('task:')) {
        validateTaskId(trimmed.slice(5).trim());
        return trimmed;
    }
    return validateBranchRef(trimmed);
}

async function runTool(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
    try {
        return await fn();
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
            isError: true,
            content: [{ type: 'text', text: message }]
        };
    }
}

export interface CreateMcpServerOptions extends McpHttpClientOptions {
    name?: string;
    version?: string;
}

export function createBranchLensMcpServer(options: CreateMcpServerOptions = {}): McpServer {
    const client = new BranchLensMcpClient(options);
    const server = new McpServer({
        name: options.name ?? 'branch-lens',
        version: options.version ?? APP_VERSION
    });

    server.registerTool(
        'list_tasks',
        {
            description: MCP_TOOL_DESCRIPTIONS.list_tasks,
            inputSchema: {
                status: z.enum(TASK_STATUS_VALUES).optional().describe('可选，按任务状态过滤')
            }
        },
        async ({ status }) => runTool(async () => {
            const query = status ? `?status=${encodeURIComponent(status)}` : '';
            const data = await client.request<{ tasks: AgentTask[] }>('GET', `/api/mcp/tasks${query}`);
            return {
                content: [
                    {
                        type: 'text',
                        text: JSON.stringify(data.tasks, null, 2)
                    }
                ]
            };
        })
    );

    server.registerTool(
        'get_task',
        {
            description: MCP_TOOL_DESCRIPTIONS.get_task,
            inputSchema: {
                taskId: z.string().min(1).max(64).describe('任务 ID')
            }
        },
        async ({ taskId }) => runTool(async () => {
            const validId = validateTaskId(taskId);
            const data = await client.request<{
                task: AgentTask;
                contextMd: string;
                images: Array<{ name: string; mimeType: string; dataBase64: string }>;
            }>('GET', `/api/mcp/tasks/${encodeURIComponent(validId)}`);

            const content: CallToolResult['content'] = [
                {
                    type: 'text',
                    text: [
                        data.contextMd.trim(),
                        '',
                        '---',
                        '### 任务元数据',
                        JSON.stringify(data.task, null, 2)
                    ].join('\n')
                }
            ];

            for (const img of data.images || []) {
                content.push({
                    type: 'image',
                    data: img.dataBase64,
                    mimeType: img.mimeType || 'image/png'
                });
            }

            return { content };
        })
    );

    server.registerTool(
        'get_annotation',
        {
            description: MCP_TOOL_DESCRIPTIONS.get_annotation,
            inputSchema: {
                cacheKey: z.string().regex(/^[a-f0-9]{16}$/, 'cacheKey 必须为 16 位十六进制').describe('视觉批注缓存键')
            }
        },
        async ({ cacheKey }) => runTool(async () => {
            const data = await client.request<AnnotationResult>(
                'GET',
                `/api/mcp/annotations/${encodeURIComponent(cacheKey)}`
            );
            return {
                content: [
                    {
                        type: 'text',
                        text: JSON.stringify(data, null, 2)
                    }
                ]
            };
        })
    );

    server.registerTool(
        'capture_preview',
        {
            description: MCP_TOOL_DESCRIPTIONS.capture_preview,
            inputSchema: {
                ref: z.string().min(1).optional().describe('分支名（如 main）或 __working__，也可传 task:<taskId>'),
                taskId: z.string().min(1).max(64).optional().describe('可选，任务 ID；传入时预览该任务 worktree 的当前未提交状态'),
                route: z.string().default('/').describe('页面路由，例如 / 或 /dashboard'),
                viewport: ViewportSchema.optional().describe('可选视口尺寸，默认 1280×800')
            }
        },
        async ({ ref, taskId, route, viewport }) => runTool(async () => {
            if (!ref && !taskId) {
                throw new Error('请至少提供 ref 或 taskId 参数之一');
            }
            const validTaskId = taskId ? validateTaskId(taskId) : undefined;
            const validRef = ref ? validateRefParam(ref) : undefined;
            const data = await client.request<{
                ref: string;
                taskId?: string;
                route: string;
                viewport: { width: number; height: number };
                domCount: number;
                mimeType: string;
                imageBase64: string;
            }>('POST', '/api/mcp/capture-preview', {
                ...(validRef ? { ref: validRef } : {}),
                ...(validTaskId ? { taskId: validTaskId } : {}),
                route,
                ...(viewport ? { viewport } : {})
            });

            return {
                content: [
                    {
                        type: 'text',
                        text: JSON.stringify({
                            ref: data.ref,
                            ...(data.taskId ? { taskId: data.taskId } : {}),
                            route: data.route,
                            viewport: data.viewport,
                            domCount: data.domCount
                        }, null, 2)
                    },
                    {
                        type: 'image',
                        data: data.imageBase64,
                        mimeType: data.mimeType || 'image/png'
                    }
                ]
            };
        })
    );

    server.registerTool(
        'compare_visual',
        {
            description: MCP_TOOL_DESCRIPTIONS.compare_visual,
            inputSchema: {
                baseRef: z.string().min(1).describe('基准分支名'),
                targetRef: z.string().min(1).optional().describe('目标分支名（与 taskId 二选一）'),
                taskId: z.string().min(1).max(64).optional().describe('可选，任务 ID；传入时对比任务工作区的当前未提交状态'),
                route: z.string().default('/').describe('页面路由，例如 / 或 /dashboard'),
                viewport: ViewportSchema.optional().describe('可选视口尺寸，默认 1280×800')
            }
        },
        async ({ baseRef, targetRef, taskId, route, viewport }) => runTool(async () => {
            if (!targetRef && !taskId) {
                throw new Error('请至少提供 targetRef 或 taskId 参数之一');
            }
            const validBaseRef = validateRefParam(baseRef);
            const validTargetRef = targetRef ? validateRefParam(targetRef) : undefined;
            const validTaskId = taskId ? validateTaskId(taskId) : undefined;

            const data = await client.request<{
                baseRef: string;
                targetRef: string;
                route: string;
                viewport: { width: number; height: number };
                imageSize: { width: number; height: number };
                totalDiffRatio: number;
                regions: AnnotatedRegion[];
                mimeType: string;
                diffImageBase64: string;
                annotatedImageBase64: string;
            }>('POST', '/api/mcp/compare-visual', {
                baseRef: validBaseRef,
                ...(validTargetRef ? { targetRef: validTargetRef } : {}),
                ...(validTaskId ? { taskId: validTaskId } : {}),
                route,
                ...(viewport ? { viewport } : {})
            });

            return {
                content: [
                    {
                        type: 'text',
                        text: JSON.stringify({
                            baseRef: data.baseRef,
                            targetRef: data.targetRef,
                            route: data.route,
                            viewport: data.viewport,
                            imageSize: data.imageSize,
                            totalDiffRatio: data.totalDiffRatio,
                            regions: data.regions
                        }, null, 2)
                    },
                    {
                        type: 'image',
                        data: data.diffImageBase64,
                        mimeType: data.mimeType || 'image/png'
                    },
                    {
                        type: 'image',
                        data: data.annotatedImageBase64,
                        mimeType: data.mimeType || 'image/png'
                    }
                ]
            };
        })
    );

    server.registerTool(
        'report_progress',
        {
            description: MCP_TOOL_DESCRIPTIONS.report_progress,
            inputSchema: {
                taskId: z.string().min(1).max(64).describe('运行中的任务 ID'),
                text: z.string().min(1).max(500).describe('一句中文进度汇报')
            }
        },
        async ({ taskId, text }) => runTool(async () => {
            const validId = validateTaskId(taskId);
            const data = await client.request<{ ok: boolean; taskId: string; event: AgentEventBrief }>(
                'POST',
                `/api/mcp/tasks/${encodeURIComponent(validId)}/progress`,
                { text }
            );
            return {
                content: [
                    {
                        type: 'text',
                        text: JSON.stringify(data, null, 2)
                    }
                ]
            };
        })
    );

    server.registerTool(
        'complete_task',
        {
            description: MCP_TOOL_DESCRIPTIONS.complete_task,
            inputSchema: {
                taskId: z.string().min(1).max(64).describe('运行中的任务 ID'),
                summary: z.string().min(1).describe('中文完成总结'),
                needsHuman: z.string().nullable().optional().describe('可选，需要用户人工决定的事项')
            }
        },
        async ({ taskId, summary, needsHuman }) => runTool(async () => {
            const validId = validateTaskId(taskId);
            const data = await client.request<{ ok: boolean; task: AgentTask }>(
                'POST',
                `/api/mcp/tasks/${encodeURIComponent(validId)}/complete`,
                {
                    summary,
                    ...(needsHuman !== undefined ? { needsHuman } : {})
                }
            );
            return {
                content: [
                    {
                        type: 'text',
                        text: JSON.stringify(data.task, null, 2)
                    }
                ]
            };
        })
    );

    server.registerTool('submit_branch_report', {
        description: MCP_TOOL_DESCRIPTIONS.submit_branch_report,
        inputSchema: reportToolSchema.shape
    }, async input => runTool(async () => {
        validateRefParam(input.ref);
        const result = await client.request('POST', '/api/mcp/branch-reports', input);
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    }));

    server.registerTool('submit_project_chronicle', {
        description: MCP_TOOL_DESCRIPTIONS.submit_project_chronicle,
        inputSchema: chronicleToolSchema.shape
    }, async input => runTool(async () => {
        const { chronicle } = await client.request<{ chronicle: StoredAgentChronicle }>(
            'POST', '/api/mcp/chronicle', parseChronicleInput(input)
        );
        const { id, headSha, phases, entries, source } = chronicle;
        return { content: [{ type: 'text', text: JSON.stringify({
            id, headSha, phasesCount: phases?.length ?? 0, entriesCount: entries?.length ?? 0, source
        }) }] };
    }));

    return server;
}
