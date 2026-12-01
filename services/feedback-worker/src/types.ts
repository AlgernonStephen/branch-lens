export interface Env {
    GITHUB_OWNER?: string;
    GITHUB_REPO?: string;
    ASSETS_REPO?: string;
    ASSETS_BRANCH?: string;
    GITHUB_TOKEN?: string;
    GITHUB_ASSETS_TOKEN?: string;
    TURNSTILE_SECRET_KEY?: string;
    ALLOWED_ORIGINS?: string;
    RATE_LIMIT?: RateLimitNamespace;
}

export interface RateLimitNamespace {
    getByName(name: string): { fetch(input: string, init: RequestInit): Promise<Response> };
}

export interface RateLimiter {
    // 返回 0 表示放行，否则返回距可再次提交的秒数。
    consume(ip: string, now: number): number | Promise<number>;
}

export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export interface HandlerDependencies {
    fetch?: Fetch;
    now?: () => number;
    rateLimiter?: RateLimiter;
}

export type Category = 'bug' | 'feature' | 'polish';

export type ImageFormat =
    | { ext: 'png'; mime: 'image/png' }
    | { ext: 'jpg'; mime: 'image/jpeg' }
    | { ext: 'webp'; mime: 'image/webp' }
    | { ext: 'gif'; mime: 'image/gif' };

export type ImageAttachment = ImageFormat & { name: string; file: File };
export interface LogAttachment {
    name: string;
    text: string;
}

export interface Feedback {
    category: Category;
    title: string;
    body: string;
    environment: string;
    images: ImageAttachment[];
    logs: LogAttachment[];
}

export interface ParsedSubmission {
    feedback: Feedback;
    turnstileToken: string;
}

export type ErrorCode =
    | 'INVALID_REQUEST'
    | 'UNSUPPORTED_ATTACHMENT'
    | 'PAYLOAD_TOO_LARGE'
    | 'NOT_FOUND'
    | 'METHOD_NOT_ALLOWED'
    | 'ORIGIN_NOT_ALLOWED'
    | 'RATE_LIMITED'
    | 'TURNSTILE_FAILED'
    | 'NOT_CONFIGURED'
    | 'SERVICE_UNAVAILABLE'
    | 'UPSTREAM_ERROR';

export interface ErrorResponse {
    ok: false;
    error: string;
    code: ErrorCode;
}

export type ValidationResult =
    | { ok: true; submission: ParsedSubmission }
    | { ok: false; status: 400 | 413 | 415; error: string; code: ErrorCode };

export interface UploadedImage {
    name: string;
    url: string;
}

export interface FeedbackIssue {
    issueNumber: number;
    issueUrl: string;
}

export interface SuccessResponse extends FeedbackIssue {
    ok: true;
    uploadedImagesCount: number;
}

export interface GitHubClient {
    uploadImageToAssetsRepo(attachment: ImageAttachment): Promise<UploadedImage>;
    createFeedbackIssue(feedback: Feedback, images: readonly UploadedImage[]): Promise<FeedbackIssue>;
}
