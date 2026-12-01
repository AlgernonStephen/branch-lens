import type { Category, Env, Feedback, FeedbackIssue, Fetch, GitHubClient, LogAttachment, UploadedImage } from './types';

const DEFAULT_OWNER = 'AlgernonStephen';
const DEFAULT_REPO = 'branch-lens';
const DEFAULT_ASSETS_REPO = 'branch-lens-feedback-assets';
const ISSUE_BODY_LIMIT = 65_536;

const CATEGORIES = {
    bug: { label: '问题反馈', prefix: '[Bug]', labels: ['triage', 'bug'] },
    feature: { label: '功能建议', prefix: '[建议]', labels: ['triage', 'enhancement'] },
    polish: { label: '体验改进', prefix: '[体验]', labels: ['triage', 'enhancement'] },
} satisfies Record<Category, { label: string; prefix: string; labels: string[] }>;

export const UPSTREAM_MESSAGE = '反馈提交服务暂时不可用，请稍后重试或改用手动提交。';

export class UpstreamError extends Error {
    constructor() {
        super(UPSTREAM_MESSAGE);
    }
}

type Operation = 'upload_image' | 'create_issue';

function failUpstream(operation: Operation, status: number | null): never {
    console.error({ event: 'feedback_github_failure', operation, status });
    throw new UpstreamError();
}

function toBase64(bytes: Uint8Array & { toBase64?: () => string }): string {
    if (bytes.toBase64) return bytes.toBase64();

    // 中间块采用 3 的倍数，避免拼接的 Base64 中间出现填充字符。
    const chunkSize = 24 * 1024;
    const encoded: string[] = [];
    for (let start = 0; start < bytes.length; start += chunkSize) {
        const chunk = bytes.subarray(start, start + chunkSize);
        encoded.push(btoa(String.fromCharCode(...chunk)));
    }
    return encoded.join('');
}

function escapeHtml(text: string): string {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function quote(text: string): string {
    // 把用户自带的 Markdown 围栏限制在描述或环境区块内。
    return text.replaceAll('<redacted>', '&lt;redacted&gt;').replace(/^/gm, '> ');
}

function fenceLength(text: string): number {
    let length = 3;
    for (const run of text.matchAll(/\x60+/g)) {
        length = Math.max(length, run[0].length + 1);
    }
    return length;
}

function renderLog(log: LogAttachment, budget: number): string {
    const start = `<details>\n<summary>📎 附件：${escapeHtml(log.name)}</summary>\n\n`;
    const end = '\n</details>';
    const available = budget - start.length - end.length - 2;
    let excerpt = log.text;
    let length = fenceLength(excerpt);

    if (excerpt.length + 2 * length > available) {
        const marker = '\n[日志超过 GitHub Issue 正文容量，已截断]';
        const room = available - marker.length;
        excerpt = excerpt.slice(0, room - 6);
        length = fenceLength(excerpt);
        if (excerpt.length + 2 * length > room) {
            // 极长的反引号序列同时占用正文和两条围栏的容量。
            excerpt = excerpt.slice(0, Math.max(Math.floor((room - 2) / 3), room - 2 * length));
            length = fenceLength(excerpt);
        }
        excerpt = excerpt.replace(/[\uD800-\uDBFF]$/u, '') + marker;
    }

    const fence = '\x60'.repeat(length);
    return `${start}${fence}\n${excerpt}\n${fence}${end}`;
}

function renderIssue(feedback: Feedback, images: readonly UploadedImage[]): string {
    const sections = [
        `## 反馈类型\n\n${CATEGORIES[feedback.category].label}`,
        `## 问题描述\n\n${quote(feedback.body)}`,
    ];
    if (images.length > 0) {
        const links = images.map(({ name, url }) => `![${escapeHtml(name).replace(/[[\]]/g, '\\$&')}](${url})`);
        sections.push(`## 截图附件\n\n${links.join('\n')}`);
    }

    const logHeading = '## 日志附件\n\n';
    const logIndex = sections.length;
    if (feedback.logs.length > 0) sections.push(logHeading);
    if (feedback.environment) sections.push(`## 脱敏运行环境\n\n${quote(feedback.environment)}`);
    sections.push('> 通过 BranchLens 匿名反馈网关提交');

    if (feedback.logs.length > 0) {
        let room = ISSUE_BODY_LIMIT - sections.join('\n\n').length - (feedback.logs.length - 1) * 2;
        const blocks = feedback.logs.map((log, index) => {
            const block = renderLog(log, Math.floor(room / (feedback.logs.length - index)));
            room -= block.length;
            return block;
        });
        sections[logIndex] += blocks.join('\n\n');
    }
    return sections.join('\n\n');
}

export function createGitHubClient(env: Env, token: string, fetcher: Fetch, now: () => number): GitHubClient {
    const owner = env.GITHUB_OWNER ?? DEFAULT_OWNER;
    const repo = env.GITHUB_REPO ?? DEFAULT_REPO;
    const assetsRepo = env.ASSETS_REPO ?? DEFAULT_ASSETS_REPO;
    const branch = env.ASSETS_BRANCH ?? 'main';
    const assetsToken = env.GITHUB_ASSETS_TOKEN?.trim() || token;

    async function request(operation: Operation, path: string, method: 'PUT' | 'POST', body: BodyInit, secret: string) {
        let response: Response;
        try {
            response = await fetcher(`https://api.github.com/repos/${encodeURIComponent(owner)}/${path}`, {
                method,
                redirect: 'manual',
                headers: {
                    Authorization: `Bearer ${secret}`,
                    Accept: 'application/vnd.github+json',
                    'User-Agent': 'BranchLens-Feedback-Worker/1.0',
                    'X-GitHub-Api-Version': '2022-11-28',
                    'Content-Type': 'application/json',
                },
                body,
            });
        } catch {
            failUpstream(operation, null);
        }
        if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            failUpstream(operation, response.status);
        }
        return response;
    }

    return {
        async uploadImageToAssetsRepo({ file, ext, name }): Promise<UploadedImage> {
            const timestamp = now();
            const month = new Date(timestamp).toISOString().slice(0, 7);
            const random = Array.from(crypto.getRandomValues(new Uint8Array(4)), byte => byte.toString(16).padStart(2, '0')).join('');
            const path = `uploads/${month}/${timestamp}-${random}.${ext}`;
            const content = toBase64(new Uint8Array(await file.arrayBuffer()));
            const metadata = JSON.stringify({ message: `添加匿名反馈截图 ${path}`, branch });
            const payload = new Blob([metadata.slice(0, -1), ',"content":"', content, '"}']);
            const response = await request('upload_image', `${encodeURIComponent(assetsRepo)}/contents/${path}`, 'PUT', payload, assetsToken);
            await response.body?.cancel().catch(() => {});
            return {
                name,
                url: `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(assetsRepo)}/${encodeURIComponent(branch)}/${path}`,
            };
        },

        async createFeedbackIssue(feedback, images): Promise<FeedbackIssue> {
            const { prefix, labels } = CATEGORIES[feedback.category];
            const subject = feedback.title.replace(/^\[bug\]/i, '[Bug]');
            const title = subject.startsWith(prefix)
                ? `${prefix} ${subject.slice(prefix.length).trimStart()}`.trimEnd()
                : `${prefix} ${subject}`;
            const body = JSON.stringify({ title, labels, body: renderIssue(feedback, images) });
            const response = await request('create_issue', `${encodeURIComponent(repo)}/issues`, 'POST', body, token);
            let data: unknown;
            try {
                data = await response.json();
            } catch {
                failUpstream('create_issue', response.status);
            }
            if (typeof data !== 'object' || data === null
                || !('number' in data) || typeof data.number !== 'number' || !Number.isSafeInteger(data.number) || data.number < 1
                || !('html_url' in data) || data.html_url !== `https://github.com/${owner}/${repo}/issues/${data.number}`) {
                failUpstream('create_issue', response.status);
            }
            return { issueNumber: data.number, issueUrl: data.html_url };
        },
    };
}
