import { readFile } from 'node:fs/promises';
import type { AgentRunOptions } from './types.js';
import { cliText, StreamCliAdapter, type CliSession, type CliStream, type EmitCliEvent, type StreamCliOptions } from './streamCli.js';

interface ClaudeBlock {
    type: string;
    text?: string;
    thinking?: string;
    name?: string;
    input?: Record<string, unknown>;
    is_error?: boolean;
    content?: string | { text?: string }[];
}

interface ClaudeEvent {
    type: string;
    subtype?: string;
    session_id?: string;
    message?: { content?: ClaudeBlock[] };
    structured_output?: unknown;
    result?: string;
    is_error?: boolean;
    errors?: unknown[];
}

export class ClaudeCodeAdapter extends StreamCliAdapter<ClaudeEvent, 'claude-code'> {
    constructor(options: StreamCliOptions = {}) {
        super('claude-code', 'claude', options, ['~/.claude/local/claude']);
    }

    protected async args(options: AgentRunOptions, { action, id }: CliSession) {
        const schema = JSON.stringify(JSON.parse(await readFile(options.schemaPath, 'utf8')));
        const mode = options.sandbox === 'read-only' ? 'plan' : options.allowWorkspaceWrite === true ? 'acceptEdits' : 'dontAsk';
        const args = ['-p', options.prompt, '--output-format', 'stream-json', '--verbose', '--json-schema', schema, '--permission-mode', mode];
        const model = options.model?.trim();
        if (model) args.push('--model', model);
        if (id) args.push('--resume', id);
        if (action === 'fork') args.push('--fork-session');
        return args;
    }

    protected async consume(event: ClaudeEvent, stream: CliStream, emit: EmitCliEvent) {
        await stream.session(event.session_id);
        switch (event.type) {
            case 'system':
                return emit('status', event.subtype === 'init' ? 'Claude Code 会话已启动' : 'Claude Code 会话状态已更新');
            case 'assistant': {
                let hasText = false;
                for (const block of event.message?.content ?? []) {
                    const text = cliText(block.text);
                    const thinking = cliText(block.thinking);
                    if (block.type === 'text' && text) {
                        await stream.message(emit, text, hasText);
                        hasText = true;
                    } else if (block.type === 'thinking' && thinking) {
                        stream.hadProgress = true;
                        await emit('thinking', thinking);
                    } else if (block.type === 'tool_use') {
                        const name = cliText(block.name) ?? '工具';
                        const kind = name === 'Bash' ? 'command'
                            : ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(name) ? 'file_change' : 'status';
                        const detail = kind === 'command' ? cliText(block.input?.command)
                            : kind === 'file_change' ? cliText(block.input?.file_path ?? block.input?.notebook_path) : undefined;
                        await stream.tool(emit, kind, name, detail);
                    }
                }
                return;
            }
            case 'user':
                for (const block of event.message?.content ?? []) {
                    if (block.type !== 'tool_result') continue;
                    stream.hadProgress = true;
                    if (!block.is_error) continue;
                    const text = Array.isArray(block.content) ? block.content.map(item => item.text).filter(Boolean).join('\n') : block.content;
                    await emit('error', cliText(text) ?? 'Claude Code 工具执行失败');
                }
                return;
            case 'result':
                if (event.is_error || event.subtype?.startsWith('error')) {
                    stream.protocolError = event.errors?.map(cliText).filter(Boolean).join('\n')
                        || cliText(event.result) || 'Claude Code 执行失败';
                    return emit('error', stream.protocolError);
                }
                stream.result = event.structured_output ?? cliText(event.result);
        }
    }
}
