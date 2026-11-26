import {
    MCP_SERVER_NOT_RUNNING_ERROR,
    readLiveRuntimeInfo,
    type RuntimeInfo
} from './runtime.js';

export type McpFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface McpHttpClientOptions {
    /** 测试可注入自定义 fetch（如直接转发到 Hono app.request），默认使用全局 fetch */
    fetchFn?: McpFetchFn;
    /** 测试可覆盖 PID 存活探测函数 */
    checkPid?: (pid: number) => boolean;
    /** 测试可直接注入 runtime 信息（默认每次从 <HOME>/runtime.json 实时读取并校验 PID） */
    getRuntime?: () => Promise<RuntimeInfo | null>;
}

export class BranchLensMcpClient {
    private readonly fetchFn: McpFetchFn;
    private readonly getRuntime: () => Promise<RuntimeInfo | null>;

    constructor(options: McpHttpClientOptions = {}) {
        this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
        this.getRuntime = options.getRuntime ?? (() => readLiveRuntimeInfo({ checkPid: options.checkPid }));
    }

    async request<T>(method: 'GET' | 'POST', apiPath: string, body?: unknown): Promise<T> {
        const runtime = await this.getRuntime();
        if (!runtime) {
            throw new Error(MCP_SERVER_NOT_RUNNING_ERROR);
        }

        const url = `http://127.0.0.1:${runtime.port}${apiPath}`;
        const headers: Record<string, string> = {
            'x-branch-lens-token': runtime.token
        };
        const init: RequestInit = { method, headers };
        if (body !== undefined) {
            headers['content-type'] = 'application/json';
            init.body = JSON.stringify(body);
        }

        let res: Response;
        try {
            res = await this.fetchFn(url, init);
        }
        catch {
            throw new Error(MCP_SERVER_NOT_RUNNING_ERROR);
        }

        const rawText = await res.text();
        let data: unknown = null;
        if (rawText) {
            try {
                data = JSON.parse(rawText);
            }
            catch {
                data = { error: rawText };
            }
        }

        if (!res.ok) {
            const msg = data && typeof data === 'object' && !Array.isArray(data) && typeof (data as { error?: unknown }).error === 'string'
                ? (data as { error: string }).error
                : `BranchLens 服务返回错误 (${res.status})`;
            throw new Error(msg);
        }

        return data as T;
    }
}
