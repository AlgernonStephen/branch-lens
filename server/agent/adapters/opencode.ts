import type { AgentRunOptions } from './types.js';
import { cliError, cliText, failedCliRun, StreamCliAdapter, type CliSession, type CliStream, type EmitCliEvent, type StreamCliOptions } from './streamCli.js';

interface OpenCodeEvent {
    type: string;
    sessionID?: string;
    part?: { text?: string; tool?: string; state?: { status?: string; input?: Record<string, unknown>; error?: unknown } };
    error?: unknown;
}

export class OpenCodeAdapter extends StreamCliAdapter<OpenCodeEvent, 'opencode'> {
    constructor(options: StreamCliOptions = {}) {
        super('opencode', 'opencode', options);
    }

    override async run(options: AgentRunOptions) {
        if (options.sandbox === 'workspace-write' && options.allowWorkspaceWrite !== true) {
            return failedCliRun('OpenCode CLI 尚未开启工作区写入授权。请在「设置 → 编程助手」中为 OpenCode 启用「允许在隔离任务 worktree 内写入文件」后再执行修改任务（先出方案 / 只读审查不受影响）。');
        }
        return super.run(options);
    }

    protected args(options: AgentRunOptions, { action, id }: CliSession) {
        const args = ['run', '--format', 'json', '--agent', options.sandbox === 'read-only' ? 'plan' : 'build'];
        const model = options.model?.trim();
        const title = options.title?.trim();
        if (model) args.push('-m', model);
        if (options.reasoningEffort) args.push('--variant', options.reasoningEffort);
        if (title) args.push('--title', `[枝镜] ${title}`);
        for (const image of options.images) args.push('-f', image);
        if (id) args.push('-s', id);
        if (action === 'fork') args.push('--fork');
        return [...args, '--', options.prompt];
    }

    protected async consume(event: OpenCodeEvent, stream: CliStream, emit: EmitCliEvent) {
        await stream.session(event.sessionID);
        switch (event.type) {
            case 'step_start':
                return emit('status', 'OpenCode 开始执行步骤');
            case 'text': {
                const text = cliText(event.part?.text);
                if (text) return stream.message(emit, text);
                return;
            }
            case 'tool_use': {
                const name = cliText(event.part?.tool) ?? '工具';
                const state = event.part?.state;
                const kind = ['bash', 'shell'].includes(name) ? 'command'
                    : ['edit', 'write', 'patch', 'apply_patch'].includes(name) ? 'file_change' : 'status';
                const detail = kind === 'command' ? cliText(state?.input?.command)
                    : kind === 'file_change' ? cliText(state?.input?.filePath) : undefined;
                await stream.tool(emit, kind, name, detail);
                if (state?.status === 'error') return emit('error', cliError(state.error) ?? `工具执行失败：${name}`);
                return;
            }
            case 'step_finish':
                return emit('status', 'OpenCode 步骤执行完成');
            case 'error':
                stream.protocolError = cliError(event.error) ?? 'OpenCode 执行失败';
                return emit('error', stream.protocolError);
        }
    }
}
