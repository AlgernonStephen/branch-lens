import type { AgentRunOptions } from './types.js';
import { cliError, cliText, StreamCliAdapter, type CliSession, type CliStream, type EmitCliEvent, type StreamCliOptions } from './streamCli.js';

interface AntigravityEvent {
    event: string;
    conversation_id?: string;
    step_update?: {
        conversation_id?: string;
        step_type: string;
        state?: string;
        text_delta?: string;
        tool_name?: string;
        tool_info?: { name?: string; parameters?: Record<string, unknown>; error?: unknown };
    };
    result?: { conversation_id?: string; status: string; response?: string; structured_output?: unknown; error?: unknown };
}

export class AntigravityAdapter extends StreamCliAdapter<AntigravityEvent, 'antigravity'> {
    constructor(options: StreamCliOptions = {}) {
        super('antigravity', 'agy', options, ['~/.antigravity/bin/agy']);
    }

    protected args(options: AgentRunOptions, { id }: CliSession) {
        // 显式选择标准模式。新版 CLI 省略模式时可能自动批准编辑。
        const mode = options.sandbox === 'read-only' ? 'plan' : options.allowWorkspaceWrite === true ? 'accept-edits' : '';
        const args = ['-p', options.prompt, '--output-format', 'stream-json', '--disable-slash-commands',
            '--mode', mode, '--json-schema', options.schemaPath];
        const model = options.model?.trim();
        if (model) args.push('--model', model);
        if (options.reasoningEffort) args.push('--effort', options.reasoningEffort);
        if (id) args.push('--conversation', id);
        return args;
    }

    protected async consume(event: AntigravityEvent, stream: CliStream, emit: EmitCliEvent) {
        const { step_update: step, result } = event;
        await stream.session(event.conversation_id ?? step?.conversation_id ?? result?.conversation_id);
        if (event.event === 'init') {
            await emit('status', 'Antigravity 会话已启动');
        } else if (event.event === 'step_update' && step?.step_type === 'agent_response') {
            const text = cliText(step.text_delta);
            if (text) await stream.message(emit, text);
            else if (step.state === 'DONE') {
                stream.hadProgress = true;
                await emit('status', '回复生成完成');
            }
        } else if (event.event === 'step_update' && step?.step_type === 'tool') {
            const info = step.tool_info;
            const name = cliText(step.tool_name) ?? cliText(info?.name) ?? '工具';
            const kind = name === 'run_command' ? 'command'
                : ['write_to_file', 'edit_file', 'replace_file_content', 'multi_replace_file_content'].includes(name) ? 'file_change' : 'status';
            const detail = kind === 'command' ? cliText(info?.parameters?.CommandLine)
                : kind === 'file_change' ? cliText(info?.parameters?.TargetFile) : undefined;
            await stream.tool(emit, kind, name, detail);
            if (info?.error) await emit('error', cliError(info.error) ?? `工具执行失败：${name}`);
        } else if (event.event === 'result' && result) {
            if (result.status === 'SUCCESS') stream.result = result.structured_output ?? cliText(result.response);
            else {
                stream.interrupted = result.status === 'CANCELED' || result.status === 'INTERRUPTED';
                stream.protocolError = cliError(result.error) ?? `Antigravity 执行未成功（${result.status}）`;
                await emit('error', stream.protocolError);
            }
        }
    }
}
