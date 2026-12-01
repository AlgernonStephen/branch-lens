import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { AgentEventBrief } from '../../types.js';

interface TurnItem {
    type: string;
    text?: string;
    phase?: string;
    summary?: string[];
    command?: string;
    exitCode?: number | null;
    changes?: { path: string }[];
    message?: string;
}

interface NotificationParams {
    thread?: { id: string };
    threadId?: string;
    turn?: { id: string; status: string; error?: { message: string } };
    turnId?: string;
    delta?: string;
    itemId?: string;
    item?: TurnItem;
    error?: { message: string };
    willRetry?: boolean;
}

interface AppServerOptions {
    onDelta?: (delta: string, meta: { itemId?: string; threadId?: string; turnId?: string; raw: string }) => void;
    emitDeltaEvents?: boolean;
}

interface RpcMessage {
    id?: number | string;
    method?: string;
    params?: NotificationParams;
    error?: { message: string };
    result?: unknown;
}

/** 每个进程执行一个轮次。等待请求应答时也分派交错到达的通知和服务端请求。 */
export class CodexAppServer {
    private readonly lines;
    private readonly messages;
    private nextId = 0;
    threadId?: string;
    turnId?: string;
    completed = false;
    hadWorkProgress = false;
    finalMessage?: string;
    private streamedMessage = '';

    constructor(
        private readonly child: Pick<ChildProcessWithoutNullStreams, 'stdin' | 'stdout'>,
        private readonly onEvent: (raw: string, brief: AgentEventBrief) => void,
        private readonly options: AppServerOptions = {}
    ) {
        this.lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
        this.messages = this.lines[Symbol.asyncIterator]();
    }

    close() {
        this.lines.close();
    }

    private send(message: object) {
        this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    }

    async request<T>(method: string, params: object): Promise<T> {
        const id = ++this.nextId;
        this.send({ id, method, params });
        for (;;) {
            const message = await this.readMessage();
            if (message.method || message.id !== id) continue;
            if (message.error) throw new Error(`Codex ${method} 请求失败：${message.error.message}`);
            return message.result as T;
        }
    }

    initialized() {
        this.send({ method: 'initialized' });
    }

    interrupt() {
        if (this.threadId && this.turnId && this.child.stdin.writable) {
            this.send({ id: ++this.nextId, method: 'turn/interrupt', params: { threadId: this.threadId, turnId: this.turnId } });
            return true;
        }
        return false;
    }

    async waitForCompletion() {
        while (!this.completed) await this.readMessage();
    }

    private async readMessage(): Promise<RpcMessage> {
        const { done, value: raw } = await this.messages.next();
        if (done) throw new Error('Codex 在协议完成前关闭了输出');
        const message: RpcMessage = JSON.parse(raw);
        if (message.method) {
            if (message.id !== undefined) {
                this.send({ id: message.id, error: { code: -32601, message: `枝镜不支持服务端请求 ${message.method}` } });
            }
            else {
                this.notification(raw, message.method, message.params ?? {});
            }
        }
        return message;
    }

    private notification(raw: string, method: string, params: NotificationParams) {
        const threadId = params.threadId ?? params.thread?.id;
        const turnId = params.turnId ?? params.turn?.id;
        if (threadId && this.threadId && threadId !== this.threadId) return;
        if (turnId && this.turnId && turnId !== this.turnId) return;
        const log = (kind: AgentEventBrief['kind'], text: string) => {
            this.onEvent(raw, { ts: new Date().toISOString(), kind, text });
        };
        switch (method) {
            case 'thread/started':
                return log('status', `Codex 会话已启动（${threadId}）`);
            case 'turn/started':
                this.turnId = turnId;
                this.streamedMessage = '';
                return log('status', '开始执行任务轮次');
            case 'item/agentMessage/delta': {
                const delta = typeof params.delta === 'string' ? params.delta : '';
                if (!delta) return;
                this.hadWorkProgress = true;
                this.streamedMessage += delta;
                this.options.onDelta?.(delta, { itemId: params.itemId, threadId, turnId, raw });
                if (this.options.emitDeltaEvents) log('message', delta);
                return;
            }
            case 'turn/completed': {
                if (params.turn?.status === 'completed') {
                    if (this.finalMessage === undefined && this.streamedMessage.trim()) this.finalMessage = this.streamedMessage;
                    this.completed = true;
                    return log('status', '任务轮次执行完成');
                }
                const reason = params.turn?.error?.message || (params.turn?.status === 'interrupted' ? 'Codex 轮次已中断' : 'Codex 执行轮次失败');
                log('error', reason);
                throw new Error(reason);
            }
            case 'error': {
                const reason = params.error?.message || 'Codex 服务报告错误';
                if (params.willRetry) return log('status', `Codex 正在重试：${reason}`);
                log('error', reason);
                throw new Error(reason);
            }
            case 'item/started':
            case 'item/completed': {
                const item = params.item!;
                if (item.type !== 'error' && item.type !== 'userMessage') this.hadWorkProgress = true;
                switch (item.type) {
                    case 'reasoning': {
                        const summary = item.summary?.join('\n').trim();
                        if (summary) log('thinking', summary);
                        return;
                    }
                    case 'commandExecution': {
                        const exit = item.exitCode == null ? '' : `（退出码 ${item.exitCode}）`;
                        return log('command', `执行命令：${item.command}${exit}`);
                    }
                    case 'fileChange':
                        return log('file_change', `文件改动：${item.changes?.slice(0, 6).map(c => c.path).join('、') || '正在更新工作区文件'}`);
                    case 'agentMessage':
                    case 'agent_message':
                        if (method === 'item/started' || !item.text?.trim()) return;
                        if (!item.phase || item.phase === 'final_answer') this.finalMessage = item.text;
                        return log('message', item.text);
                    case 'error':
                        if (method === 'item/completed' || item.message?.trim()) {
                            return log('status', `提示：${item.message ?? raw}`);
                        }
                }
            }
        }
    }
}
