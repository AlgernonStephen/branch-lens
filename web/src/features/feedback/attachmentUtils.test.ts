// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_IMAGE_FILE_BYTES,
  MAX_TEXT_FILE_BYTES,
  classifyFeedbackFile,
  compressImageIfNeeded,
  deriveGatewayTitleAndBody,
  extractPastedImages,
  formatAttachmentSize,
  mapFeedbackKindToCategory,
  processFeedbackFiles,
  sanitizeLogText,
  submitFeedbackToGateway,
} from './attachmentUtils';
import { buildFeedbackMarkdown, collectSanitizedEnvSummary } from './feedbackBuilder';

function createSizedFile(name: string, sizeBytes: number, type: string): File {
  const bytes = new Uint8Array(sizeBytes);
  return new File([bytes], name, { type });
}

describe('REQ-047 attachmentUtils 附件校验、脱敏与网关封装', () => {
  it('严格脱敏 macOS / Linux / Windows 用户路径与常见 Token', () => {
    const raw = [
      'Error at /Users/demo-user/workspace/demo-app/src/main.ts:12',
      'Cache dir /home/ci-runner/.cache/branch-lens',
      'Win path C:\\Users\\tester\\Documents\\repo\\vite.config.ts',
      'GH_TOKEN=ghp_mockToken1234567890',
      'GH_OAUTH=gho_mockOAuthToken98765',
      'GH_PAT=github_pat_mockFineGrained123456',
      'OPENAI=sk-proj-mockSecretKey987654321',
      'NPM=npm_mockPublishToken123456',
      'GEMINI=AIzaSyMockGeminiKey1234567890abcdef',
      'REQ=https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse&key=mockQuerySecret98765#frag',
      'ALT=https://api.example.com/v1/test?api_key=mockApiKeyQuery1234&page=2',
      'x-goog-api-key: mockHeaderGeminiSecret99',
      'x-api-key: mockHeaderAnthropicSecret88',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
    ].join('\n');

    const cleaned = sanitizeLogText(raw);

    expect(cleaned).not.toContain('demo-user');
    expect(cleaned).not.toContain('ci-runner');
    expect(cleaned).not.toContain('tester');
    expect(cleaned).not.toContain('ghp_mockToken');
    expect(cleaned).not.toContain('gho_mockOAuth');
    expect(cleaned).not.toContain('github_pat_mock');
    expect(cleaned).not.toContain('sk-proj-mock');
    expect(cleaned).not.toContain('npm_mockPublish');
    expect(cleaned).not.toContain('AIzaSyMockGeminiKey');
    expect(cleaned).not.toContain('mockQuerySecret98765');
    expect(cleaned).not.toContain('mockApiKeyQuery1234');
    expect(cleaned).not.toContain('mockHeaderGeminiSecret99');
    expect(cleaned).not.toContain('mockHeaderAnthropicSecret88');
    expect(cleaned).not.toContain('eyJhbGci');

    expect(cleaned).toContain('/Users/<redacted>/workspace/demo-app/src/main.ts:12');
    expect(cleaned).toContain('/home/<redacted>/.cache/branch-lens');
    expect(cleaned).toContain('C:\\Users\\<redacted>\\Documents\\repo\\vite.config.ts');
    expect(cleaned).toContain('GEMINI=[REDACTED_TOKEN]');
    expect(cleaned).toContain('?alt=sse&key=[REDACTED_TOKEN]#frag');
    expect(cleaned).toContain('?api_key=[REDACTED_TOKEN]&page=2');
    expect(cleaned).toContain('x-goog-api-key: [REDACTED_TOKEN]');
    expect(cleaned).toContain('x-api-key: [REDACTED_TOKEN]');
    expect(cleaned).toContain('[REDACTED_TOKEN]');
  });

  it('准确拦截非法文件类型（.svg / .exe）并放行合法图片与日志类型', () => {
    expect(classifyFeedbackFile({ name: 'pic.png', type: 'image/png' }).ok).toBe(true);
    expect(classifyFeedbackFile({ name: 'photo.webp', type: 'image/webp' }).ok).toBe(true);
    expect(classifyFeedbackFile({ name: 'anim.gif', type: 'image/gif' }).ok).toBe(true);
    expect(classifyFeedbackFile({ name: 'runtime.log', type: '' }).ok).toBe(true);
    expect(classifyFeedbackFile({ name: 'trace.json', type: 'application/json' }).ok).toBe(true);

    const svgRes = classifyFeedbackFile({ name: 'vector.svg', type: 'image/svg+xml' });
    expect(svgRes.ok).toBe(false);

    const exeRes = classifyFeedbackFile({ name: 'installer.exe', type: 'application/octet-stream' });
    expect(exeRes.ok).toBe(false);

    const spoofedRes = classifyFeedbackFile({ name: 'payload.exe', type: 'image/png' });
    expect(spoofedRes.ok).toBe(false);
  });

  it('校验附件数量上限（4）、单图体积上限（4 MB）与文本日志上限（100 KB）', async () => {
    const oversizedImg = createSizedFile('huge.png', MAX_IMAGE_FILE_BYTES + 1024, 'image/png');
    const oversizedLog = new File(['x'.repeat(MAX_TEXT_FILE_BYTES + 10)], 'huge.log', {
      type: 'text/plain',
    });
    const resOversize = await processFeedbackFiles([oversizedImg, oversizedLog], []);
    expect(resOversize.added).toHaveLength(0);
    expect(resOversize.errors).toHaveLength(2);
    expect(resOversize.errors[0]).toContain('4 MB');
    expect(resOversize.errors[1]).toContain('100 KB');

    const fiveFiles = Array.from({ length: 5 }, (_, i) =>
      createSizedFile(`shot-${i + 1}.png`, 2048, 'image/png'),
    );
    const resFive = await processFeedbackFiles(fiveFiles, []);
    expect(resFive.added).toHaveLength(4);
    expect(resFive.errors[0]).toContain('最多支持 4 个附件');
  });

  it('动态反引号围栏保护：日志内容含 ``` 时外层自动升级为 ```` 围栏', () => {
    const env = collectSanitizedEnvSummary({ version: '0.4.1', host: 'browser', os: 'macOS' });
    const md = buildFeedbackMarkdown({
      kind: 'bug',
      title: '代码块日志测试',
      description: '附带包含围栏的日志',
      includeEnv: false,
      env,
      textAttachments: [
        {
          name: 'crash.md',
          sanitizedContent: '报错信息:\n```ts\nthrow new Error("boom")\n```',
        },
      ],
    });
    expect(md).toContain('<details>');
    expect(md).toContain('<summary>📎 crash.md（已自动脱敏）</summary>');
    expect(md).toContain('````markdown');
    expect(md).toContain('````\n\n</details>');
  });

  it('正确映射反馈类型并自动补齐缺失标题/正文', () => {
    expect(mapFeedbackKindToCategory('bug')).toBe('bug');
    expect(mapFeedbackKindToCategory('feature')).toBe('feature');
    expect(mapFeedbackKindToCategory('ux')).toBe('polish');

    expect(deriveGatewayTitleAndBody('', '第一行是核心问题描述\n第二行是复现步骤')).toEqual({
      title: '第一行是核心问题描述',
      body: '第一行是核心问题描述\n第二行是复现步骤',
    });

    expect(deriveGatewayTitleAndBody('只有标题的快捷反馈', '')).toEqual({
      title: '只有标题的快捷反馈',
      body: '只有标题的快捷反馈',
    });

    expect(formatAttachmentSize(512)).toBe('512 B');
    expect(formatAttachmentSize(248 * 1024)).toBe('248 KB');
    expect(formatAttachmentSize(2.5 * 1024 * 1024)).toBe('2.5 MB');
  });

  it('从剪贴板提取截图并按序命名为 screenshot-1.png / screenshot-2.png，纯文本不触发', () => {
    const textOnly = {
      items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }],
      files: [],
    } as unknown as DataTransfer;
    expect(extractPastedImages(textOnly, [])).toHaveLength(0);

    const png = createSizedFile('image.png', 1024, 'image/png');
    const imgClipboard = {
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => png }],
      files: [png],
    } as unknown as DataTransfer;
    const firstBatch = extractPastedImages(imgClipboard, []);
    expect(firstBatch).toHaveLength(1);
    expect(firstBatch[0].name).toBe('screenshot-1.png');

    const secondBatch = extractPastedImages(imgClipboard, ['screenshot-1.png']);
    expect(secondBatch).toHaveLength(1);
    expect(secondBatch[0].name).toBe('screenshot-2.png');
  });

  it('直传网关封装：正确组装 multipart FormData 并处理成功与限流响应', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          issueNumber: 88,
          issueUrl: 'https://github.com/AlgernonStephen/branch-lens/issues/88',
          uploadedImagesCount: 1,
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const png = createSizedFile('ui.png', 512, 'image/png');
    const processed = await processFeedbackFiles([png], []);

    const res = await submitFeedbackToGateway({
      endpoint: 'https://feedback.example.workers.dev/api/feedback',
      kind: 'ux',
      title: '按钮间距微调',
      description: '窄屏下略紧凑',
      includeEnv: true,
      envText: '- 版本: v0.4.1',
      website: '',
      attachments: processed.added,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res).toEqual({
      ok: true,
      issueNumber: 88,
      issueUrl: 'https://github.com/AlgernonStephen/branch-lens/issues/88',
      uploadedImagesCount: 1,
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://feedback.example.workers.dev/api/feedback');
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(FormData);
    const fd = init.body as FormData;
    expect(fd.get('category')).toBe('polish');
    expect(fd.get('title')).toBe('按钮间距微调');
    expect(fd.get('body')).toBe('窄屏下略紧凑');
    expect(fd.get('environment')).toBe('- 版本: v0.4.1');
    expect(fd.get('website')).toBe('');
    expect(fd.getAll('attachments')).toHaveLength(1);
  });

  it('超过 1.8 MB 的静态图通过 Canvas 等比压缩至最大宽 1920px 的 WebP，GIF 动图跳过压缩', async () => {
    const drawImageMock = vi.fn();
    const closeMock = vi.fn();
    const origCreateImageBitmap = (globalThis as unknown as { createImageBitmap?: unknown })
      .createImageBitmap;
    (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap = vi
      .fn()
      .mockResolvedValue({ width: 3840, height: 2160, close: closeMock });

    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ drawImage: drawImageMock } as unknown as CanvasRenderingContext2D);
    const toBlobSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((cb, type) => {
        cb(new Blob([new Uint8Array(240 * 1024)], { type: type || 'image/webp' }));
      });

    try {
      const bigPng = createSizedFile('retina-capture.png', 2.4 * 1024 * 1024, 'image/png');
      const compressedRes = await compressImageIfNeeded(bigPng);
      expect(compressedRes.compressed).toBe(true);
      expect(compressedRes.file.name).toBe('retina-capture.webp');
      expect(compressedRes.file.type).toBe('image/webp');
      expect(compressedRes.file.size).toBeLessThan(bigPng.size);
      // 确认按比例缩小到最大宽 1920px (3840x2160 -> 1920x1080)
      expect(drawImageMock).toHaveBeenCalledWith(expect.anything(), 0, 0, 1920, 1080);
      expect(closeMock).toHaveBeenCalledTimes(1);

      const bigGif = createSizedFile('anim.gif', 2.4 * 1024 * 1024, 'image/gif');
      const gifRes = await compressImageIfNeeded(bigGif);
      expect(gifRes.compressed).toBe(false);
      expect(gifRes.file).toBe(bigGif);
    } finally {
      getContextSpy.mockRestore();
      toBlobSpy.mockRestore();
      (globalThis as unknown as { createImageBitmap?: unknown }).createImageBitmap =
        origCreateImageBitmap;
    }
  });
});
