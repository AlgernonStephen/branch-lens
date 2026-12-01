import { createGitHubClient, UpstreamError, UPSTREAM_MESSAGE } from './github';
import { consumeGlobalLimit, createMemoryRateLimiter } from './rate-limit';
import type { Env, ErrorCode, ErrorResponse, Fetch, HandlerDependencies, SuccessResponse, UploadedImage } from './types';
import { validateForm } from './validate';

export { FeedbackRateLimit } from './rate-limit';

const MAX_REQUEST_SIZE = 12 * 1024 * 1024;
const TURNSTILE_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

function allowedOrigin(origin: string | null, extraOrigins: string | undefined): origin is string {
    if (origin === null) return false;
    if (origin === 'https://algernonstephen.github.io' || origin === 'file://') return true;

    const local = /^(?:http:\/\/(?:127\.0\.0\.1|localhost)|(?:app|electron|dsh):\/\/[a-z0-9._-]+)(?::(\d{1,5}))?$/i.exec(origin);
    if (local) return local[1] === undefined || (Number(local[1]) > 0 && Number(local[1]) <= 65_535);

    return /^https?:\/\/[^/?#\s,@]+$/i.test(origin)
        && (extraOrigins?.split(',').some(value => value.trim() === origin) ?? false);
}

async function verifyTurnstile(fetcher: Fetch, secret: string, token: string, ip: string): Promise<boolean> {
    if (!token || token.length > 2048) return false;

    const body = new URLSearchParams({ secret, response: token });
    if (ip !== 'unknown') body.set('remoteip', ip);
    try {
        const response = await fetcher(TURNSTILE_URL, { method: 'POST', body, redirect: 'manual' });
        if (!response.ok) {
            await response.body?.cancel();
            return false;
        }
        const result: unknown = await response.json();
        return typeof result === 'object' && result !== null && 'success' in result && result.success === true;
    } catch {
        return false;
    }
}

export function createFeedbackHandler(deps: HandlerDependencies = {}) {
    const fetcher: Fetch = deps.fetch ?? ((input, init) => fetch(input, init));
    const now = deps.now ?? Date.now;
    const limit = createMemoryRateLimiter();

    return async (request: Request, env: Env): Promise<Response> => {
        const { pathname } = new URL(request.url);
        const origin = request.headers.get('Origin');
        const cors = new Headers({ Vary: 'Origin' });
        if (allowedOrigin(origin, env.ALLOWED_ORIGINS)) cors.set('Access-Control-Allow-Origin', origin);

        function error(status: number, code: ErrorCode, message: string, extra?: Record<string, string>) {
            const body: ErrorResponse = { ok: false, error: message, code };
            const headers = new Headers(cors);
            for (const [key, value] of Object.entries(extra ?? {})) headers.set(key, value);
            return Response.json(body, { status, headers });
        }

        if (pathname === '/health') {
            if (request.method !== 'GET') return error(405, 'METHOD_NOT_ALLOWED', '不支持此请求方法。', { Allow: 'GET' });
            return Response.json({ ok: true, service: 'branchlens-feedback-worker' }, { headers: cors });
        }
        if (pathname !== '/api/feedback' && pathname !== '/api/feedback/') {
            return error(404, 'NOT_FOUND', '未找到请求的接口。');
        }
        if (request.method !== 'OPTIONS' && request.method !== 'POST') {
            return error(405, 'METHOD_NOT_ALLOWED', '不支持此请求方法。', { Allow: 'POST, OPTIONS' });
        }
        if ((origin !== null || request.method === 'OPTIONS') && !cors.has('Access-Control-Allow-Origin')) {
            return error(403, 'ORIGIN_NOT_ALLOWED', '不允许的请求来源。');
        }
        if (request.method === 'OPTIONS') {
            cors.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
            cors.set('Access-Control-Allow-Headers', 'Content-Type');
            cors.set('Access-Control-Max-Age', '86400');
            return new Response(null, { status: 204, headers: cors });
        }

        const contentType = request.headers.get('Content-Type');
        if (!contentType || !/^multipart\/form-data(?:\s*;|$)/i.test(contentType)) {
            return error(400, 'INVALID_REQUEST', '请使用 multipart/form-data 提交反馈。');
        }
        const tooLarge = () => error(413, 'PAYLOAD_TOO_LARGE', '反馈请求不得超过 12 MB。');
        const contentLength = request.headers.get('Content-Length');
        if (contentLength !== null && Number(contentLength) > MAX_REQUEST_SIZE) return tooLarge();

        const ip = request.headers.get('CF-Connecting-IP')?.trim()
            || request.headers.get('X-Forwarded-For')?.split(',')[0].trim()
            || 'unknown';
        let retryAfter: number;
        try {
            if (deps.rateLimiter) retryAfter = await deps.rateLimiter.consume(ip, now());
            else if (env.RATE_LIMIT) retryAfter = await consumeGlobalLimit(env.RATE_LIMIT, ip);
            else retryAfter = await limit.consume(ip, now());
        } catch {
            console.error({ event: 'feedback_rate_limit_unavailable' });
            return error(503, 'SERVICE_UNAVAILABLE', '反馈提交服务暂时不可用，请稍后重试。');
        }
        if (retryAfter > 0) {
            return error(429, 'RATE_LIMITED', '提交过于频繁，请稍后再试。', {
                'Retry-After': String(retryAfter),
                'Access-Control-Expose-Headers': 'Retry-After',
            });
        }

        let form: FormData;
        let bytesRead = 0;
        // 即使请求缺少 Content-Length，也按实际读取的字节数限制解析器。
        const bounded = request.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                bytesRead += chunk.byteLength;
                if (bytesRead > MAX_REQUEST_SIZE) controller.error(new Error('请求体过大。'));
                else controller.enqueue(chunk);
            },
        }));
        try {
            form = await new Response(bounded, { headers: { 'Content-Type': contentType } }).formData();
        } catch {
            if (bytesRead > MAX_REQUEST_SIZE) return tooLarge();
            return error(400, 'INVALID_REQUEST', '无法读取反馈表单，请重试。');
        }

        const parsed = await validateForm(form);
        if (!parsed.ok) return error(parsed.status, parsed.code, parsed.error);
        const { feedback, turnstileToken } = parsed.submission;
        const secret = env.TURNSTILE_SECRET_KEY?.trim();
        if (secret && !await verifyTurnstile(fetcher, secret, turnstileToken, ip)) {
            return error(403, 'TURNSTILE_FAILED', '人机验证未通过，请重试。');
        }

        const token = env.GITHUB_TOKEN?.trim();
        if (!token) return error(503, 'NOT_CONFIGURED', '反馈网关尚未完成配置，请改用手动提交。');

        const github = createGitHubClient(env, token, fetcher, now);
        try {
            const images: UploadedImage[] = [];
            for (const attachment of feedback.images) {
                images.push(await github.uploadImageToAssetsRepo(attachment));
            }
            const issue = await github.createFeedbackIssue(feedback, images);
            const result: SuccessResponse = { ok: true, ...issue, uploadedImagesCount: images.length };
            return Response.json(result, { status: 201, headers: cors });
        } catch (cause) {
            if (!(cause instanceof UpstreamError)) throw cause;
            return error(502, 'UPSTREAM_ERROR', UPSTREAM_MESSAGE);
        }
    };
}

export default { fetch: createFeedbackHandler() };
