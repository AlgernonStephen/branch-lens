import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker, { createFeedbackHandler } from './index';
import { createMemoryRateLimiter } from './rate-limit';
import type { Env, Fetch } from './types';
import { sanitizeSensitiveText, validateForm } from './validate';

const ISSUES = 'https://api.github.com/repos/AlgernonStephen/branch-lens/issues';
const ASSETS = 'https://api.github.com/repos/AlgernonStephen/branch-lens-feedback-assets/contents/';
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const ISSUE_URL = 'https://github.com/AlgernonStephen/branch-lens/issues/47';
const TOKEN = 'fixture-only-github-credential';
const NOW = Date.UTC(2026, 11, 1);
const MIB = 1024 * 1024;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0xfe];
const WEBP = [0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50];
const GIF89A = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61];
const GIF87A = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61];

interface Call {
    url: string;
    init: RequestInit;
}

function form(fields: Record<string, string> = {}): FormData {
    const data = new FormData();
    for (const [key, value] of Object.entries({
        category: 'bug', title: '导入项目', body: '保存后列表没有刷新。', ...fields,
    })) {
        data.set(key, value);
    }
    return data;
}

function attach(data: FormData, name: string, bytes: BlobPart, mime = 'application/octet-stream') {
    data.append('attachments', new Blob([bytes], { type: mime }), name);
}

function post(data: FormData, headers?: HeadersInit, path = '/api/feedback'): Request {
    return new Request(`https://worker.example${path}`, { method: 'POST', body: data, headers });
}

function githubResponse(url: string): Response {
    if (url === ISSUES) return Response.json({ number: 47, html_url: ISSUE_URL }, { status: 201 });
    if (url.startsWith(ASSETS)) return new Response(null, { status: 201 });
    assert.fail(`未预期的上游请求 ${url}`);
}

function fixture(customFetch: Fetch = async url => githubResponse(url), env: Env = {}) {
    const calls: Call[] = [];
    const workerEnv = { GITHUB_TOKEN: TOKEN, ...env };
    let time = NOW;
    const handler = createFeedbackHandler({
        fetch: async (url, init) => {
            calls.push({ url, init });
            return customFetch(url, init);
        },
        now: () => time,
        rateLimiter: createMemoryRateLimiter(),
    });
    return {
        calls,
        request: (request: Request) => handler(request, workerEnv),
        submit: (data = form(), headers?: HeadersInit) => handler(post(data, headers), workerEnv),
        advance: (minutes: number) => { time += minutes * 60 * 1000; },
    };
}

function issuePayload(call: Call): { title: string; labels: string[]; body: string } {
    assert.equal(call.url, ISSUES);
    assert.equal(call.init.method, 'POST');
    assert.equal(call.init.redirect, 'manual');
    assert.equal(typeof call.init.body, 'string');
    return JSON.parse(call.init.body as string);
}

async function expectError(response: Response, status: number, code: string) {
    assert.equal(response.status, status);
    const body = await response.json();
    assert.equal(body.ok, false);
    assert.equal(body.code, code);
    return body;
}

test('GET /health 返回状态、Vary 和安全 CORS 头', async () => {
    const origin = 'https://algernonstephen.github.io';
    const response = await worker.fetch(new Request('https://worker.example/health', { headers: { Origin: origin } }), {});
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, service: 'branchlens-feedback-worker' });
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
    assert.equal(response.headers.get('Vary'), 'Origin');

    const denied = await worker.fetch(new Request('https://worker.example/health', { headers: { Origin: 'https://evil.example' } }), {});
    assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
});

for (const origin of [
    'https://algernonstephen.github.io', 'http://127.0.0.1:4950', 'http://127.0.0.1',
    'http://localhost:5173', 'http://localhost', 'file://', 'app://branchlens',
    'electron://branchlens', 'dsh://branchlens', 'https://extra.example',
]) {
    test(`允许白名单来源 ${origin} 预检与提交`, async () => {
        const f = fixture(undefined, { ALLOWED_ORIGINS: ' https://one.example, https://extra.example ' });
        const headers = { Origin: origin };
        const preflight = await f.request(new Request('https://worker.example/api/feedback/', { method: 'OPTIONS', headers }));
        assert.equal(preflight.status, 204);
        assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
        assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
        assert.equal(preflight.headers.get('Access-Control-Allow-Headers'), 'Content-Type');
        assert.equal(preflight.headers.get('Access-Control-Max-Age'), '86400');
        assert.equal(preflight.headers.get('Vary'), 'Origin');
        assert.equal(f.calls.length, 0);
        const result = await f.request(post(form(), headers, '/api/feedback/'));
        assert.equal(result.status, 201);
        assert.equal(result.headers.get('Access-Control-Allow-Origin'), origin);
    });
}

test('拒绝不合法 Origin，允许无 Origin 的 POST', async () => {
    const f = fixture(undefined, { ALLOWED_ORIGINS: '*' });
    for (const origin of [
        'https://evil.example', 'https://algernonstephen.github.io.evil.example', 'http://localhost.evil.example',
        'http://127.0.0.1:65536', 'http://localhost:0', 'app://branchlens/path', 'file://evil.example',
        'http://localhost, https://evil.example', 'null', '*',
    ]) {
        const headers = { Origin: origin };
        for (const response of [
            await f.request(new Request('https://worker.example/api/feedback', { method: 'OPTIONS', headers })),
            await f.submit(form(), headers),
        ]) {
            assert.equal(response.headers.get('Access-Control-Allow-Origin'), null, origin);
            assert.equal(response.headers.get('Vary'), 'Origin');
            assert.deepEqual(await expectError(response, 403, 'ORIGIN_NOT_ALLOWED'), {
                ok: false, error: '不允许的请求来源。', code: 'ORIGIN_NOT_ALLOWED',
            });
        }
    }
    await expectError(await f.request(new Request('https://worker.example/api/feedback', {
        method: 'OPTIONS',
    })), 403, 'ORIGIN_NOT_ALLOWED');
    assert.equal(f.calls.length, 0);
    const allowed = await f.submit();
    assert.equal(allowed.status, 201);
    assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), null);
});

test('未知路径、方法、不合法 Content-Type 和损坏表单', async () => {
    const f = fixture();
    const send = (path: string, init?: RequestInit) => f.request(new Request(`https://worker.example${path}`, init));
    await expectError(await send('/missing'), 404, 'NOT_FOUND');
    const method = await send('/api/feedback', { method: 'GET' });
    await expectError(method, 405, 'METHOD_NOT_ALLOWED');
    assert.equal(method.headers.get('Allow'), 'POST, OPTIONS');
    await expectError(await send('/health', { method: 'POST' }), 405, 'METHOD_NOT_ALLOWED');
    for (const type of ['application/json', 'multipart/form-data-extra', 'multipart/form-data', 'multipart/form-data; boundary=fixture']) {
        await expectError(await send('/api/feedback', {
            method: 'POST', body: '不合法的请求体', headers: { 'Content-Type': type },
        }), 400, 'INVALID_REQUEST');
    }
    assert.equal(f.calls.length, 0);
});

test('限制请求体的声明长度和实际流长度', async () => {
    const f = fixture();
    const tooLarge = String(12 * MIB + 1);
    await expectError(await f.submit(form(), { 'Content-Length': tooLarge }), 413, 'PAYLOAD_TOO_LARGE');

    const padded = form();
    padded.set('extra', 'x'.repeat(12 * MIB));
    await expectError(await f.submit(padded), 413, 'PAYLOAD_TOO_LARGE');
    await expectError(await f.submit(padded, { 'Content-Length': '123' }), 413, 'PAYLOAD_TOO_LARGE');
    assert.equal(f.calls.length, 0);
});

for (const [category, rawTitle, title, labels, label] of [
    ['bug', ' \n导入\r\n  项目\t ', '[Bug] 导入 项目', ['triage', 'bug'], '问题反馈'],
    ['bug', '[bug]\t导入', '[Bug] 导入', ['triage', 'bug'], '问题反馈'],
    ['feature', '导入', '[建议] 导入', ['triage', 'enhancement'], '功能建议'],
    ['polish', '[体验] 导入', '[体验] 导入', ['triage', 'enhancement'], '体验改进'],
    ['ux', '导入', '[体验] 导入', ['triage', 'enhancement'], '体验改进'],
] as const) {
    test(`纯文本反馈归一化分类、标题和标签 ${category} ${title}`, async () => {
        const f = fixture();
        const response = await f.submit(form({ category, title: rawTitle, body: ' 保存后列表没有刷新。 ' }));
        assert.equal(response.status, 201);
        assert.deepEqual(await response.json(), {
            ok: true, issueNumber: 47, issueUrl: ISSUE_URL, uploadedImagesCount: 0,
        });
        assert.equal(f.calls.length, 1);
        const issue = issuePayload(f.calls[0]);
        assert.equal(issue.title, title);
        assert.deepEqual(issue.labels, labels);
        assert.match(issue.body, new RegExp(`## 反馈类型\\n\\n${label}`));
        assert.match(issue.body, /## 问题描述\n\n> 保存后列表没有刷新。/);
        assert.match(issue.body, /> 通过 BranchLens 匿名反馈网关提交$/);
        assert.doesNotMatch(issue.body, /## (截图附件|日志附件|脱敏运行环境)/);
    });
}

test('校验必填项、长度、文本类型与重复字段，并允许最大长度', async () => {
    const cases: Record<string, string>[] = [
        { category: 'other' },
        { title: ' ' },
        { title: '字'.repeat(161) },
        { body: ' ' },
        { body: '字'.repeat(6001) },
        { environment: '字'.repeat(1501) },
    ];
    for (const fields of cases) {
        const f = fixture();
        await expectError(await f.submit(form(fields)), 400, 'INVALID_REQUEST');
        assert.equal(f.calls.length, 0);
    }

    const f = fixture();
    const duplicate = form();
    duplicate.append('category', 'feature');
    const fileField = form();
    fileField.set('environment', new Blob(['环境']), 'runtime.txt');
    const textAttachment = form();
    textAttachment.append('attachments', '附件');
    for (const invalid of [duplicate, fileField, textAttachment]) {
        await expectError(await f.submit(invalid), 400, 'INVALID_REQUEST');
    }
    assert.equal(f.calls.length, 0);
    const valid = form({ title: ' 字'.trim().repeat(160), body: '字'.repeat(6000), environment: '字'.repeat(1500) });
    assert.equal((await f.submit(valid)).status, 201);
});

test('按四种图片魔数生成上传路径、Base64 和公开 Markdown 链接', async () => {
    const f = fixture(undefined, { GITHUB_ASSETS_TOKEN: 'fixture-only-assets-credential' });
    const data = form();
    const images = [
        { ext: 'png', bytes: PNG }, { ext: 'jpg', bytes: JPEG },
        { ext: 'webp', bytes: WEBP }, { ext: 'gif', bytes: GIF89A },
    ];
    for (const { ext, bytes } of images) {
        attach(data, `图[${ext}].unknown`, Uint8Array.from(bytes), 'text/plain');
    }
    const response = await f.submit(data);
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { ok: true, issueNumber: 47, issueUrl: ISSUE_URL, uploadedImagesCount: 4 });
    assert.equal(f.calls.length, 5);
    const issue = issuePayload(f.calls[4]);
    assert.match(issue.body, /## 截图附件/);
    assert.equal(new Headers(f.calls[4].init.headers).get('Authorization'), `Bearer ${TOKEN}`);
    for (const [index, { ext, bytes }] of images.entries()) {
        const { url, init } = f.calls[index];
        assert.equal(init.method, 'PUT');
        assert.equal(init.redirect, 'manual');
        const path = url.slice(ASSETS.length);
        assert.ok(url.startsWith(ASSETS));
        assert.match(path, new RegExp(`^uploads/2026-12/${NOW}-[0-9a-f]{8}\\.${ext}$`));
        const headers = new Headers(init.headers);
        assert.equal(headers.get('Authorization'), 'Bearer fixture-only-assets-credential');
        assert.equal(headers.get('Accept'), 'application/vnd.github+json');
        assert.equal(headers.get('User-Agent'), 'BranchLens-Feedback-Worker/1.0');
        assert.equal(headers.get('X-GitHub-Api-Version'), '2022-11-28');
        assert.equal(headers.get('Content-Type'), 'application/json');
        const payload = JSON.parse(await new Response(init.body).text());
        assert.equal(payload.branch, 'main');
        assert.equal(payload.content, Buffer.from(bytes).toString('base64'));
        assert.ok(issue.body.includes(`![图\\[${ext}\\].unknown](https://raw.githubusercontent.com/AlgernonStephen/branch-lens-feedback-assets/main/${path})`));
    }

    const olderGif = form();
    attach(olderGif, 'older.gif', Uint8Array.from(GIF87A));
    assert.equal((await f.submit(olderGif)).status, 201);
});

test('4 MB 图片通过分块 Base64 编码，合计不超过 10 MB 时通过', async () => {
    const f = fixture();
    const data = form();
    const maxImage = new Uint8Array(4 * MIB).fill(0xee);
    maxImage.set(PNG);
    attach(data, 'full.png', maxImage);
    const response = await f.submit(data);
    assert.equal(response.status, 201);
    const upload = f.calls[0];
    assert.equal(new Headers(upload.init.headers).get('Authorization'), `Bearer ${TOKEN}`);
    const payload = JSON.parse(await new Response(upload.init.body).text());
    assert.equal(payload.content, Buffer.from(maxImage).toString('base64'));
    assert.doesNotMatch(payload.content, /[\r\n]/);
});

test('拒绝伪装的 SVG、HTML、脚本、PE、ELF、Mach-O、ZIP 及非 UTF-8 或含 NUL 的日志', async () => {
    const cases: [string, BlobPart, string?][] = [
        ['fake.png', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'image/png'],
        ['fake.log', '\uFEFF <!-- 注释 --> <?xml version="1.0"?> <SvG/>'],
        ['fake.txt', '<!DOCTYPE html><html></html>'],
        ['fragment.log', '<img src="https://example.invalid/image">'],
        ['fake.md', '<SCRIPT type="text/javascript">void 0</SCRIPT>'],
        ['fake.log', '#!/bin/sh\nexit'],
        ['fake.png', Uint8Array.of(0x4d, 0x5a, 0x90), 'image/png'],
        ['fake.txt', Uint8Array.of(0x4d, 0x5a, 0x41)],
        ['fake.log', Uint8Array.of(0x7f, 0x45, 0x4c, 0x46)],
        ['fake.md', Uint8Array.of(0xcf, 0xfa, 0xed, 0xfe)],
        ['fake.json', Uint8Array.of(0x50, 0x4b, 0x03, 0x04)],
        ['fake.log', Uint8Array.of(0xc3, 0x28)],
        ['fake.log', Uint8Array.of(0x61, 0, 0x62)],
        ['fake.webp', Uint8Array.from([...WEBP.slice(0, 8), 0x4e, ...WEBP.slice(9)])],
        ['fake.zip', '文本内容'],
    ];
    for (const [name, bytes, mime] of cases) {
        const f = fixture();
        const data = form();
        attach(data, 'valid.jpg', Uint8Array.from(JPEG));
        attach(data, name, bytes, mime);
        await expectError(await f.submit(data), 415, 'UNSUPPORTED_ATTACHMENT');
        assert.equal(f.calls.length, 0, name);
    }
});

test('日志扩展名、文件名、UTF-8、脱敏与动态反引号围栏', async () => {
    const f = fixture();
    const mac = '/Users/fixture-macos/secret';
    const linux = '/home/fixture-linux/project';
    const windows = 'D:\\Users\\fixture-windows\\proj';
    const github = 'ghp_' + 'fixture';
    const openai = 'sk-' + 'x'.repeat(16);
    const fence = '\x60'.repeat(3);
    const data = form({ title: `路径 ${mac}`, body: `日志 ${github} 和 ${windows}`, environment: `${linux} ${openai}` });
    attach(data, '../<report>&[fixture].LOG', `诊断记录 ${mac} ${windows} ${github} ${openai}\n${fence}\n</details>\n${fence}\n结束`, 'image/png');
    attach(data, 'summary.txt', '普通文本');
    attach(data, 'steps.md', '## Markdown');
    attach(data, 'facts.json', JSON.stringify({ path: windows }));
    assert.equal((await f.submit(data)).status, 201);
    assert.equal(f.calls.length, 1);
    const issue = issuePayload(f.calls[0]);
    assert.equal(issue.title, '[Bug] 路径 /Users/<redacted>/secret');
    for (const secret of ['fixture-macos', 'fixture-linux', 'fixture-windows', github, openai]) {
        assert.ok(!issue.body.includes(secret), secret);
    }
    const logFence = '\x60'.repeat(4);
    assert.ok(issue.body.includes(
        `<details>\n<summary>📎 附件：report&amp;[fixture].LOG</summary>\n\n${logFence}\n诊断记录 /Users/<redacted>/secret C:\\Users\\<redacted>\\proj [REDACTED] [REDACTED]\n${fence}\n</details>\n${fence}\n结束\n${logFence}\n</details>`,
    ));
    assert.ok(issue.body.includes('## 日志附件\n\n'));
    assert.ok(issue.body.includes('## 脱敏运行环境\n\n> /home/&lt;redacted&gt;/project [REDACTED]'));
    assert.ok(issue.body.includes(JSON.stringify({ path: 'C:\\Users\\<redacted>\\proj' })));
    for (const name of ['summary.txt', 'steps.md', 'facts.json']) {
        assert.ok(issue.body.includes(`<summary>📎 附件：${name}</summary>`));
    }

    const directForm = form();
    attach(directForm, '..\\nested\\<a>\n.txt', '内容');
    const direct = await validateForm(directForm);
    assert.equal(direct.ok, true);
    assert.equal(direct.submission.feedback.logs[0].name, 'a.txt');
});

test('脱敏列出的所有密钥前缀和 Bearer 令牌', () => {
    const secrets = [
        ...['ghp_', 'gho_', 'ghu_', 'ghs_', 'github_pat_', 'sk-', 'npm_', 'AIza', 'Bearer ']
            .map(prefix => prefix + 'x'.repeat(24)),
    ];
    assert.equal(sanitizeSensitiveText(secrets.join('\n')), secrets.map(() => '[REDACTED]').join('\n'));
});

test('反馈正文和日志附件脱敏 API Key 查询参数与请求头', async () => {
    const f = fixture();
    const googleKey = 'AIza' + 'x'.repeat(35);
    const diagnostics = [
        `独立令牌 ${googleKey}`,
        `https://example.test/models?alt=sse&key=${googleKey}%2Bfixture&page=2`,
        'https://example.test/models?api_key=fixture-query-key&page=2',
        'https://example.test/models?ApIkEy=fixture-compact-key#details',
        `x-goog-api-key: ${googleKey}.fixture`,
        'X-Api-Key = fixture-header-key',
        '已脱敏 https://example.test/models?key=[REDACTED]&page=2',
        'x-api-key: [REDACTED]',
    ];
    const redacted = [
        '独立令牌 [REDACTED]',
        'https://example.test/models?alt=sse&key=[REDACTED]&page=2',
        'https://example.test/models?api_key=[REDACTED]&page=2',
        'https://example.test/models?ApIkEy=[REDACTED]#details',
        'x-goog-api-key: [REDACTED]',
        'X-Api-Key = [REDACTED]',
        '已脱敏 https://example.test/models?key=[REDACTED]&page=2',
        'x-api-key: [REDACTED]',
    ];
    const data = form({ body: diagnostics.join('\n') });
    attach(data, 'diagnostics.log', diagnostics.join('\n'));
    assert.equal((await f.submit(data)).status, 201);
    const { body } = issuePayload(f.calls[0]);
    const fence = '\x60'.repeat(3);
    assert.ok(body.includes(`## 问题描述\n\n${redacted.map(line => `> ${line}`).join('\n')}\n\n## 日志附件`));
    assert.ok(body.includes(`<summary>📎 附件：diagnostics.log</summary>\n\n${fence}\n${redacted.join('\n')}\n${fence}\n</details>`));
});

test('多份接近 100 KB 的日志保持 Issue 容量、围栏和截断提示', async () => {
    const f = fixture();
    const data = form({ body: '\n内容'.repeat(2000), environment: '环境'.repeat(750) });
    attach(data, 'first.log', 'x'.repeat(102_400));
    attach(data, 'backticks.log', '\x60'.repeat(102_400));
    attach(data, 'third.log', 'y'.repeat(102_400));
    attach(data, 'fourth.log', 'z'.repeat(102_400));
    assert.equal((await f.submit(data)).status, 201);
    const issue = issuePayload(f.calls[0]);
    assert.ok(issue.body.length <= 65_536);
    const blocks = [...issue.body.matchAll(/<details>\n<summary>[^<]+<\/summary>\n\n(\x60+)\n([\s\S]*?)\n\1\n<\/details>/g)];
    assert.equal(blocks.length, 4);
    for (const [, fence, log] of blocks) {
        assert.ok(log.includes('已截断'));
        assert.ok(!log.includes(fence));
    }
    assert.ok(issue.body.includes('## 脱敏运行环境'));
    assert.ok(issue.body.endsWith('> 通过 BranchLens 匿名反馈网关提交'));
});

test('超 100 KB 日志、五个附件、超 4 MB 单文件和超 10 MB 合计拒收', async () => {
    const f = fixture();
    const log = form();
    attach(log, 'huge.txt', 'x'.repeat(102_401));
    await expectError(await f.submit(log), 413, 'PAYLOAD_TOO_LARGE');

    const many = form();
    for (let i = 0; i < 5; i++) attach(many, `log-${i}.txt`, '诊断记录');
    await expectError(await f.submit(many), 400, 'INVALID_REQUEST');

    const single = form();
    const oversized = new Uint8Array(4 * MIB + 1);
    oversized.set(PNG);
    attach(single, 'big.png', oversized);
    await expectError(await f.submit(single), 413, 'PAYLOAD_TOO_LARGE');

    const total = form();
    const image = new Uint8Array(Math.floor(3.5 * MIB));
    image.set(PNG);
    for (let i = 0; i < 3; i++) attach(total, `image-${i}.png`, image);
    await expectError(await f.submit(total), 413, 'PAYLOAD_TOO_LARGE');
    assert.equal(f.calls.length, 0);
});

test('蜜罐优先静默拒收，跳过附件和外部校验', async () => {
    const f = fixture(undefined, { TURNSTILE_SECRET_KEY: 'fixture-turnstile-secret' });
    const data = form({ category: 'invalid', website: ' ' });
    data.append('website', ' https://junk.example ');
    attach(data, 'fake.png', '<svg/>');
    assert.deepEqual(await expectError(await f.submit(data), 400, 'INVALID_REQUEST'), {
        ok: false, error: '请求无效。', code: 'INVALID_REQUEST',
    });
    assert.equal(f.calls.length, 0);
});

test('按同一 IP 的两个滑动窗口限制频率，窗口过期后恢复', async () => {
    const f = fixture();
    const headers = { 'CF-Connecting-IP': '192.0.2.10', Origin: 'https://algernonstephen.github.io' };
    const submitFive = async () => {
        for (let i = 0; i < 5; i++) assert.equal((await f.submit(form(), headers)).status, 201);
    };
    await submitFive();
    const sixth = await f.submit(form(), headers);
    await expectError(sixth, 429, 'RATE_LIMITED');
    assert.equal(sixth.headers.get('Retry-After'), '600');
    assert.equal(sixth.headers.get('Access-Control-Expose-Headers'), 'Retry-After');

    f.advance(10);
    await submitFive();
    f.advance(10);
    await submitFive();
    f.advance(10);
    const sixteenth = await f.submit(form(), headers);
    await expectError(sixteenth, 429, 'RATE_LIMITED');
    assert.equal(sixteenth.headers.get('Retry-After'), '1800');
    assert.equal(f.calls.length, 15);
    assert.equal((await f.submit(form(), { 'CF-Connecting-IP': '192.0.2.11' })).status, 201);
    f.advance(30);
    assert.equal((await f.submit(form(), headers)).status, 201);
});

test('共享限流绑定跨 handler 生效，优先使用 CF-Connecting-IP', async () => {
    const keys: string[] = [];
    const shards: string[] = [];
    const limit = createMemoryRateLimiter();
    const env: Env = {
        GITHUB_TOKEN: TOKEN,
        RATE_LIMIT: {
            getByName(name) {
                shards.push(name);
                return {
                    async fetch(_url, init) {
                        assert.equal(typeof init.body, 'string');
                        const key = init.body as string;
                        keys.push(key);
                        return Response.json(await limit.consume(key, NOW));
                    },
                };
            },
        },
    };
    const first = createFeedbackHandler({ fetch: async url => githubResponse(url) });
    const second = createFeedbackHandler({ fetch: async url => githubResponse(url) });
    for (let i = 0; i < 5; i++) {
        assert.equal((await first(post(form(), {
            'CF-Connecting-IP': '192.0.2.10', 'X-Forwarded-For': `192.0.2.${i + 20}`,
        }), env)).status, 201);
    }
    const limited = await second(post(form(), { 'X-Forwarded-For': '192.0.2.10, 192.0.2.42' }), env);
    await expectError(limited, 429, 'RATE_LIMITED');
    assert.equal(new Set(shards).size, 1);
    assert.equal(new Set(keys).size, 1);
    assert.match(keys[0], /^[a-f0-9]{64}$/);
    assert.equal(shards[0], keys[0].slice(0, 2));
});

test('Turnstile 配置后先验 token，验过后才调用 GitHub', async () => {
    const secret = 'fixture-turnstile-secret';
    const f = fixture(async (url, init) => {
        if (url !== SITEVERIFY) return githubResponse(url);
        assert.equal(init.method, 'POST');
        assert.equal(init.redirect, 'manual');
        assert.ok(init.body instanceof URLSearchParams);
        assert.equal(init.body.get('secret'), secret);
        assert.equal(init.body.get('remoteip'), '192.0.2.10');
        return Response.json({ success: init.body.get('response') === 'passed' });
    }, { TURNSTILE_SECRET_KEY: secret });
    const headers = { 'CF-Connecting-IP': '192.0.2.10' };
    await expectError(await f.submit(form(), headers), 403, 'TURNSTILE_FAILED');
    assert.equal(f.calls.length, 0);
    await expectError(await f.submit(form({ turnstileToken: 'failed' }), headers), 403, 'TURNSTILE_FAILED');
    assert.deepEqual(f.calls.map(call => call.url), [SITEVERIFY]);
    assert.equal((await f.submit(form({ turnstileToken: 'passed' }), headers)).status, 201);
    assert.deepEqual(f.calls.map(call => call.url), [SITEVERIFY, SITEVERIFY, ISSUES]);
});

test('Turnstile 上游失败时拒绝，空配置时跳过', async () => {
    for (const fetcher of [
        async () => new Response(null, { status: 503 }),
        async () => new Response('不是 JSON'),
        async () => Response.json({ success: 'true' }),
        async () => { throw new Error('网络不可用'); },
    ]) {
        const f = fixture(fetcher, { TURNSTILE_SECRET_KEY: 'fixture-turnstile-secret' });
        const response = await f.submit(form({ turnstileToken: 'fixture-response' }));
        await expectError(response, 403, 'TURNSTILE_FAILED');
        assert.deepEqual(f.calls.map(call => call.url), [SITEVERIFY]);
    }
    const f = fixture(undefined, { TURNSTILE_SECRET_KEY: '  ' });
    assert.equal((await f.submit(form({ turnstileToken: 'ignored' }))).status, 201);
    assert.deepEqual(f.calls.map(call => call.url), [ISSUES]);
});

test('Turnstile 302 重定向返回 403，取消响应体且不调用 GitHub', async t => {
    const upstream = Response.json({ success: true }, {
        status: 302,
        headers: { Location: 'https://redirect.example/verify' },
    });
    assert.ok(upstream.body);
    const cancel = t.mock.method(upstream.body, 'cancel');
    const f = fixture(async () => upstream, { TURNSTILE_SECRET_KEY: 'fixture-turnstile-secret' });

    await expectError(await f.submit(form({ turnstileToken: 'fixture-response' })), 403, 'TURNSTILE_FAILED');
    assert.deepEqual(f.calls.map(({ url, init }) => [url, init.redirect]), [[SITEVERIFY, 'manual']]);
    assert.equal(cancel.mock.callCount(), 1);
});

test('缺少 GitHub Token 返回 503 且不请求 GitHub', async () => {
    const f = fixture(undefined, { GITHUB_TOKEN: ' ' });
    await expectError(await f.submit(), 503, 'NOT_CONFIGURED');
    assert.equal(f.calls.length, 0);
});

test('GitHub 302 重定向返回 502，取消响应体并只记录上游状态码', async t => {
    const upstream = Response.json({ number: 47, html_url: ISSUE_URL }, {
        status: 302,
        headers: { Location: 'https://redirect.example/issues' },
    });
    assert.ok(upstream.body);
    const cancel = t.mock.method(upstream.body, 'cancel');
    const log = t.mock.method(console, 'error', () => {});
    const f = fixture(async () => upstream);

    await expectError(await f.submit(), 502, 'UPSTREAM_ERROR');
    assert.deepEqual(f.calls.map(({ url, init }) => [url, init.redirect]), [[ISSUES, 'manual']]);
    assert.equal(cancel.mock.callCount(), 1);
    assert.deepEqual(log.mock.calls.map(call => call.arguments), [
        [{ event: 'feedback_github_failure', operation: 'create_issue', status: 302 }],
    ]);
});

test('GitHub HTTP/网络或响应格式错误返回 502，日志仅记录结构化状态', async t => {
    const captured: unknown[][] = [];
    t.mock.method(console, 'error', (...values: unknown[]) => { captured.push(values); });
    const scenarios = [
        { operation: 'upload_image', status: 409, fetcher: async () => new Response(TOKEN, { status: 409 }) },
        { operation: 'create_issue', status: 401, fetcher: async () => new Response(TOKEN, { status: 401 }) },
        { operation: 'create_issue', status: 201, fetcher: async () => Response.json({ number: 47, html_url: 'https://evil.example' }, { status: 201 }) },
        { operation: 'create_issue', status: 201, fetcher: async () => new Response(TOKEN, { status: 201 }) },
        { operation: 'create_issue', status: null, fetcher: async () => { throw new Error(TOKEN); } },
    ];
    for (const { operation, status, fetcher } of scenarios) {
        const f = fixture(fetcher);
        const data = form();
        if (operation === 'upload_image') attach(data, 'broken.jpg', Uint8Array.from(JPEG));
        const response = await f.submit(data);
        assert.deepEqual(await expectError(response, 502, 'UPSTREAM_ERROR'), {
            ok: false, error: '反馈提交服务暂时不可用，请稍后重试或改用手动提交。', code: 'UPSTREAM_ERROR',
        });
        assert.equal(f.calls.length, 1);
        assert.deepEqual(captured.shift(), [{ event: 'feedback_github_failure', operation, status }]);
    }
});
