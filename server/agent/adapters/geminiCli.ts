import type { AgentRunOptions } from './types.js';
import { cliError, cliText, StreamCliAdapter, type CliSession, type CliStream, type EmitCliEvent, type StreamCliOptions } from './streamCli.js';

interface GeminiEvent {
    type: string;
    session_id?: string;
    role?: string;
    content?: string;
    delta?: boolean;
    tool_name?: string;
    parameters?: Record<string, unknown>;
    status?: string;
    error?: unknown;
    message?: string;
    response?: string;
    result?: string;
}

export class GeminiCliAdapter extends StreamCliAdapter<GeminiEvent, 'gemini-cli'> {
    constructor(options: StreamCliOptions = {}) {
        super('gemini-cli', 'gemini', options);
    }

    protected args(options: AgentRunOptions, { id }: CliSession) {
        const mode = options.sandbox === 'read-only' ? 'plan' : options.allowWorkspaceWrite === true ? 'auto_edit' : 'default';
        const args = ['-p', options.prompt, '--output-format', 'stream-json', '--approval-mode', mode];
        const model = options.model?.trim();
        if (model) args.push('--model', model);
        if (id) args.push('--resume', id);
        return args;
    }

    protected async consume(event: GeminiEvent, stream: CliStream, emit: EmitCliEvent) {
        switch (event.type) {
            case 'init':
                await stream.session(event.session_id);
                return emit('status', 'Gemini 会话已启动');
            case 'message': {
                const text = cliText(event.content);
                if (event.role === 'assistant' && text) return stream.message(emit, text, event.delta === true);
                return;
            }
            case 'tool_use': {
                const name = cliText(event.tool_name) ?? '工具';
                const kind = ['shell', 'bash', 'run_shell_command'].includes(name) ? 'command'
                    : ['write_file', 'replace', 'edit'].includes(name) ? 'file_change' : 'status';
                const detail = kind === 'command' ? cliText(event.parameters?.command)
                    : kind === 'file_change' ? cliText(event.parameters?.file_path) : undefined;
                return stream.tool(emit, kind, name, detail);
            }
            case 'tool_result':
                stream.hadProgress = true;
                if (event.status === 'error') return emit('error', cliError(event.error) ?? 'Gemini 工具执行失败');
                return emit('status', '工具执行完成');
            case 'error':
                stream.protocolError = cliError(event.error) ?? cliText(event.message) ?? 'Gemini 执行出错';
                return emit('error', stream.protocolError);
            case 'result':
                if (event.status === 'error' || event.status === 'failed') {
                    stream.protocolError = cliError(event.error) ?? cliText(event.message) ?? stream.protocolError ?? 'Gemini 执行失败';
                    return emit('error', stream.protocolError);
                }
                // Gemini 会发送非致命 error 事件，以最终成功状态为准。
                if (event.status === 'success') stream.protocolError = undefined;
                stream.result = cliText(event.response) ?? cliText(event.result);
        }
    }
}
