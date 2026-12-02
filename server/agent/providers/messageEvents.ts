import { array, content, json, object, string, timestamp, tokens, type LocalEvent, type LocalStep, type Row } from './localSessions.js';

export function toolSteps(call: Row): LocalStep[] {
    const id = call.id ?? call.callId ?? call.toolCallId ?? call.tool_use_id ?? call.callID;
    const state = object(call.state);
    const details = object(call.function);
    const input = call.input ?? call.args ?? call.arguments ?? call.parameters ?? state.input ?? details.arguments;
    const output = call.output ?? call.result ?? call.resultDisplay ?? call.response ?? state.output ?? state.error;
    const steps: LocalStep[] = [{ kind: 'tool_call', id, name: call.name ?? call.tool ?? call.toolName ?? details.name, value: json(input) ?? input }];
    if (output !== undefined) steps.push({ kind: 'tool_result', id, value: content(output) ?? output,
        failed: state.status === 'error' || call.status === 'error' || call.isError === true });
    return steps;
}

export function messageEvent(row: Row, assumedAt?: string): LocalEvent | undefined {
    const role = row.role ?? row.type ?? row.kind;
    const body = row.content ?? row.text ?? row.message ?? row.parts;
    const user = role === 'user' || role === 'human' || role === 1;
    const assistant = role === 'gemini' || role === 'assistant' || role === 'model' || role === 'ai' || role === 2;
    const event: LocalEvent = { at: timestamp(row.timestamp ?? row.createdAt ?? row.created_at ?? row.time) ?? assumedAt,
        branch: string(row.gitBranch ?? row.branch), sha: string(row.gitSha ?? row.commitSha), steps: [] };
    if (user || assistant) {
        event.model = string(row.model ?? row.modelId ?? row.modelID ?? row.modelName) ?? string(object(row.model).name);
        event.usage = assistant ? tokens(row.tokens ?? row.usage ?? row.tokenUsage) : undefined;
        event.modelCall = assistant;
        const reasoning = [string(row.thinking ?? row.reasoning), ...array(row.thoughts).map(value => {
            const thought = object(value);
            return string(value) ?? string(thought.description ?? thought.text ?? thought.subject);
        })].filter(Boolean).join('\n');
        if (reasoning) event.steps.push({ kind: 'thinking', text: reasoning });

        const text = Array.isArray(body) ? content(body.filter(value => {
            const type = object(value).type;
            return !type || type === 'text' || type === 'input_text' || type === 'output_text';
        })) : content(body);
        if (text) event.steps.push({ kind: user ? 'user' : 'assistant', text });
        for (const value of array(body)) {
            const block = object(value);
            if (block.type === 'thinking' || block.type === 'reasoning') {
                event.steps.push({ kind: 'thinking', text: block.thinking ?? block.text });
            } else if (block.type === 'tool_call' || block.type === 'tool_use' || block.type === 'tool-invocation') {
                event.steps.push(...toolSteps(block));
            } else if (block.type === 'tool_result') {
                event.steps.push({ kind: 'tool_result', id: block.tool_use_id ?? block.toolCallId, value: block.content ?? block.output,
                    failed: block.is_error === true });
            }
        }
        for (const call of array(row.toolCalls ?? row.tool_calls)) event.steps.push(...toolSteps(object(call)));
    } else if (role === 'tool_call' || role === 'tool_use' || role === 'tool') {
        if (role === 'tool' && (body !== undefined || row.output !== undefined)) {
            event.steps.push({ kind: 'tool_result', id: row.toolCallId ?? row.tool_call_id ?? row.callId, value: content(body) ?? row.output ?? body });
        } else event.steps.push(...toolSteps(row));
    } else if (role === 'tool_result') {
        event.steps.push({ kind: 'tool_result', id: row.toolCallId ?? row.tool_call_id ?? row.callId, value: row.output ?? row.result ?? body,
            failed: row.isError === true });
    } else if (role === 'thinking' || role === 'reasoning' || role === 'system' || role === 'error') {
        event.steps.push({ kind: role === 'reasoning' ? 'thinking' : role, text: content(body) });
    }
    if (event.steps.length || event.usage) return event;
}

export function messageRow(row: Row): Row {
    const data = object(row.message ?? row.payload ?? row.data);
    return { ...row, ...data, type: data.type ?? data.role ?? row.type };
}
