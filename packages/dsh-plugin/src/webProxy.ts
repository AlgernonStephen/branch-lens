import { realpath } from 'node:fs/promises';
import { request, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import path from 'node:path';
import type { HealthResponse, RepoTreeResponse } from 'branch-lens/launcher';
import type { DshActiveContext } from './client/switchLayout.js';
import type { createRuntime } from './runtime.js';

interface WebRoute {
    kind: 'exact' | 'prefix';
    path: string;
    handler(req: IncomingMessage, res: ServerResponse): void | Promise<void>;
}

export interface WebServer {
    readonly port?: number;
    readonly protocol?: 'http:' | 'https:';
    getOrigin?(): string;
    register(route: WebRoute): () => void;
}

const mount = '/branch-lens';
const repoPathLimit = 4096;
const bodyLimit = 32 * 1024;
const blocked = '禁止通过 Web 代理访问 MCP 接口';

function parseAuthority(value?: string) {
    if (!value || /\s/.test(value)) return;
    const match = /^(\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::([1-9]\d{0,4}))?$/i.exec(value);
    if (!match) return;
    const hostname = match[1].toLowerCase();
    const valid = hostname.startsWith('[')
        ? isIP(hostname.slice(1, -1)) === 6
        : hostname.replace(/\.$/, '').split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
    const port = match[2] === undefined ? undefined : Number(match[2]);
    if (valid && (port === undefined || port <= 65535)) return { hostname, port };
}

export function isTrustedHostHeader(
    hostHeader: string | undefined, expectedPort: number | undefined, trustedHosts: readonly string[]
): boolean {
    const host = parseAuthority(hostHeader);
    if (!host) return false;
    const { hostname, port } = host;
    if (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]') {
        return expectedPort === undefined || (port === undefined
            ? expectedPort === 80 || expectedPort === 443
            : port === expectedPort);
    }
    return trustedHosts.some(value => {
        const trusted = parseAuthority(value);
        return trusted?.hostname === hostname && (trusted.port === undefined
            ? port === undefined || port === 80 || port === 443
            : port === trusted.port);
    });
}

function proxyPathError(pathname: string): string | undefined {
    // 检查原始路径的每层百分号编码，转发时仍保留原始编码及查询参数。
    for (;;) {
        const segments = pathname.replaceAll('\\', '/').split('/').filter(segment => segment && segment !== '.');
        if (segments.includes('..') || (segments[0]?.toLowerCase() === 'api' && segments[1]?.toLowerCase() === 'mcp')) {
            return blocked;
        }
        if (segments.join('/') === 'api/dsh/register-origin') {
            return 'DSH 来源登记仅允许插件直连枝镜';
        }
        const decoded = pathname.replace(/%([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
        if (decoded === pathname) return;
        pathname = decoded;
    }
}

function sameOrigin(headers: IncomingHttpHeaders, protocol: 'http:' | 'https:') {
    const site = headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
    if (headers.origin === undefined) return true;
    const match = /^(https?):\/\/([^/]+)$/.exec(headers.origin);
    if (!match) return false;
    // 浏览器的同源标记包含对外协议。缺少该标记时按 DSH 监听协议核对。
    if (site !== 'same-origin' && match[1] + ':' !== protocol) return false;
    const origin = parseAuthority(match[2]);
    const host = parseAuthority(headers.host)!; // 路由入口已校验 Host。
    const defaultPort = match[1] === 'https' ? 443 : 80;
    return origin?.hostname === host.hostname && (origin.port ?? defaultPort) === (host.port ?? defaultPort);
}

function json(res: ServerResponse, status: number, data: object) {
    if (res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
}

async function readDshContext(req: IncomingMessage, res: ServerResponse): Promise<DshActiveContext | undefined> {
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
        length += chunk.length;
        if (length > bodyLimit) {
            req.resume();
            json(res, 413, { error: '工作区同步请求过大' });
            return;
        }
        chunks.push(chunk);
    }
    let body: Record<string, unknown>;
    try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
        json(res, 400, { error: '工作区同步请求必须为有效的 JSON' });
        return;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        json(res, 400, { error: '工作区同步请求必须为 JSON 对象' });
        return;
    }
    const context: DshActiveContext = {};
    for (const key of ['sessionId', 'sessionTitle', 'workspaceId', 'workspaceTitle'] as const) {
        const value = body[key];
        if (value === undefined) continue;
        if (typeof value !== 'string') {
            json(res, 400, { error: `参数 ${key} 必须为字符串` });
            return;
        }
        context[key] = value;
    }
    const cwd = body.cwd ?? body.repoPath;
    if (cwd !== undefined) {
        if (typeof cwd !== 'string' || cwd.length > repoPathLimit || cwd.includes('\0') || !path.isAbsolute(cwd)) {
            json(res, 400, { error: 'cwd 或 repoPath 必须为有效的绝对路径，且最多 4096 字符' });
            return;
        }
        try {
            context.cwd = await realpath(cwd);
        } catch {
            json(res, 400, { error: '无法解析 DSH 工作区路径' });
            return;
        }
    }
    return context;
}

async function syncDshContext(res: ServerResponse, url: string, health: HealthResponse, context: DshActiveContext, invalidate: () => void) {
    const post = (endpoint: string, body: object) => fetch(url + endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(15000)
    });
    try {
        const updated = await post('/api/repo/dsh-context', context);
        if (updated.ok || updated.status === 400) {
            const reply = await updated.json();
            if (updated.ok && reply.tree?.repoPath && reply.tree.repoPath !== health.activeRepoPath) invalidate();
            json(res, updated.status, reply);
            return;
        }
        await updated.body?.cancel();
        if (updated.status !== 404) {
            json(res, 502, { ok: false, error: `枝镜同步 DSH 上下文失败（HTTP ${updated.status}）` });
            return;
        }

        const { activeRepoPath } = health;
        const { cwd: repoPath } = context;
        if (!repoPath || repoPath === activeRepoPath) {
            json(res, 200, { ok: true, switched: false, activeRepoPath });
            return;
        }
        const selected = await post('/api/repo/select', { repoPath });
        if (selected.status === 400) {
            await selected.body?.cancel();
            json(res, 200, { ok: false, skipped: true, reason: 'not-git-repo', activeRepoPath });
            return;
        }
        if (!selected.ok) {
            await selected.body?.cancel();
            json(res, 502, { ok: false, error: `枝镜切换仓库失败（HTTP ${selected.status}）` });
            return;
        }
        const tree: RepoTreeResponse = await selected.json();
        invalidate();
        json(res, 200, { ok: true, switched: true, activeRepoPath: tree.repoPath });
    } catch {
        invalidate();
        json(res, 502, { ok: false, error: '无法连接枝镜以同步 DSH 上下文' });
    }
}

function endToEndHeaders(incoming: IncomingHttpHeaders) {
    const headers = { ...incoming };
    const connection = headers.connection?.toLowerCase().split(',').map(token => token.trim()) ?? [];
    for (const name of ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
        'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade', ...connection]) {
        delete headers[name];
    }
    return headers;
}

function proxy(req: IncomingMessage, res: ServerResponse, port: number, target: string, write: boolean, invalidate: () => void) {
    const headers = endToEndHeaders(req.headers);
    delete headers.host;
    delete headers.cookie;
    delete headers['x-branch-lens-passive'];
    if (write) {
        // 入口已校验同源。受信任的 DSH 域名与环回上游使用不同的来源。
        delete headers.origin;
        delete headers['sec-fetch-site'];
    }
    const onError = () => {
        // 客户端主动关闭转发时，本地上游仍可用。
        if (res.destroyed || req.aborted) return;
        invalidate();
        if (res.headersSent) res.destroy();
        else json(res, 502, { error: '枝镜代理请求失败' });
    };
    const upstream = request({ hostname: '127.0.0.1', port, path: target, method: req.method, headers }, incoming => {
        const responseHeaders = endToEndHeaders(incoming.headers);
        delete responseHeaders['x-frame-options'];
        delete responseHeaders['content-security-policy'];
        if (/^text\/html(?:;|$)/i.test(responseHeaders['content-type'] ?? '')) {
            responseHeaders['content-security-policy'] = "frame-ancestors 'self'";
        }
        incoming.on('error', onError);
        res.writeHead(incoming.statusCode!, responseHeaders);
        incoming.pipe(res);
    });
    upstream.on('error', onError);
    req.once('error', () => upstream.destroy());
    res.once('close', () => {
        if (!res.writableFinished) upstream.destroy();
    });
    req.pipe(upstream);
}

export function* registerWebProxy(
    webServer: WebServer,
    runtime: Pick<ReturnType<typeof createRuntime>, 'connect'> & Partial<Pick<ReturnType<typeof createRuntime>, 'invalidate' | 'connectIfRunning'>>,
    trustedHosts: readonly string[]
) {
    const invalidate = () => runtime.invalidate?.();
    const handler: WebRoute['handler'] = async (req, res) => {
        const host = req.headers.host;
        if (!isTrustedHostHeader(host, webServer.port, trustedHosts)) {
            json(res, 403, { error: '不被信任的 Host' });
            return;
        }
        const target = req.url!;
        const searchAt = target.indexOf('?');
        const pathname = searchAt === -1 ? target : target.slice(0, searchAt);
        const search = searchAt === -1 ? '' : target.slice(searchAt);
        if (pathname === mount) {
            res.writeHead(302, { Location: './branch-lens/' + search });
            res.end();
            return;
        }
        const rest = pathname.slice(mount.length);
        const pathError = pathname.startsWith(mount + '/') ? proxyPathError(rest) : blocked;
        if (pathError) {
            json(res, 403, { error: pathError });
            return;
        }
        const status = rest === '/dsh/status';
        const sync = rest === '/dsh/sync-repo';
        if ((status && req.method !== 'GET') || (sync && req.method !== 'POST')) {
            res.setHeader('Allow', status ? 'GET' : 'POST');
            json(res, 405, { error: '此接口不支持该请求方法' });
            return;
        }
        const write = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
        const protocol = webServer.protocol ?? 'http:';
        if (write && !sameOrigin(req.headers, protocol)) {
            json(res, 403, { error: sync ? '工作区同步仅允许同源请求' : '禁止跨站请求访问枝镜接口' });
            return;
        }
        let context: DshActiveContext | undefined;
        if (sync) {
            context = await readDshContext(req, res);
            if (!context) return;
        }
        const passive = req.headers['x-branch-lens-passive'] === '1';
        const origin = `${protocol}//${host!.toLowerCase()}`;
        let health: HealthResponse | null = null;
        try {
            health = passive && runtime.connectIfRunning
                ? await runtime.connectIfRunning(origin) : await runtime.connect(false, origin);
        } catch (error) {
            const message = (error as Error).message;
            if (!passive || runtime.connectIfRunning || !/服务未运行/.test(message)) {
                json(res, 503, { ok: false, error: `枝镜服务暂不可用：${message}` });
                return;
            }
        }
        if (res.destroyed) return;
        if (!health) {
            res.writeHead(204);
            res.end();
            return;
        }
        const { port, activeRepoPath, version } = health;
        const url = `http://127.0.0.1:${port}`;
        if (status) json(res, 200, { ok: true, port, url, activeRepoPath, version });
        else if (context) await syncDshContext(res, url, health, context, invalidate);
        else proxy(req, res, port, rest + search, write, invalidate);
    };

    yield webServer.register({ kind: 'exact', path: mount, handler });
    yield webServer.register({ kind: 'exact', path: mount + '/', handler });
    // DSH 的前缀匹配会在注册路径末尾补上斜杠。
    yield webServer.register({ kind: 'prefix', path: mount, handler });
}
