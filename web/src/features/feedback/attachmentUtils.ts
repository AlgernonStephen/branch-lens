import type { FeedbackKind } from './feedbackBuilder';

export const MAX_FEEDBACK_ATTACHMENTS = 4;
export const IMAGE_COMPRESS_THRESHOLD_BYTES = Math.round(1.8 * 1024 * 1024);
export const MAX_IMAGE_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_TEXT_FILE_BYTES = 100 * 1024;
export const MAX_TOTAL_ATTACHMENTS_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_COMPRESS_WIDTH = 1920;

export const MAX_GATEWAY_TITLE_LENGTH = 160;
export const MAX_GATEWAY_BODY_LENGTH = 6000;
export const MAX_GATEWAY_ENV_LENGTH = 1500;
export const AUTO_TITLE_MAX_LENGTH = 48;

export const FEEDBACK_FILE_ACCEPT =
  'image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif,.txt,.log,.md,.json';

const ALLOWED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const ALLOWED_TEXT_EXTS = new Set(['.txt', '.log', '.md', '.json']);

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
};

export type FeedbackGatewayCategory = 'bug' | 'feature' | 'polish';

export interface FeedbackAttachmentItem {
  id: string;
  kind: 'image' | 'text';
  file: File;
  name: string;
  size: number;
  originalSize: number;
  compressed: boolean;
  previewUrl?: string;
  sanitizedContent?: string;
}

export interface FeedbackGatewaySuccess {
  ok: true;
  issueNumber: number;
  issueUrl: string;
  uploadedImagesCount: number;
}

export interface FeedbackGatewayFailure {
  ok: false;
  error: string;
  code?: string;
  status?: number;
}

export type FeedbackGatewayResult = FeedbackGatewaySuccess | FeedbackGatewayFailure;

let attachmentSeq = 0;

function createAttachmentId(): string {
  attachmentSeq += 1;
  return `att-${Date.now()}-${attachmentSeq}`;
}

export function mapFeedbackKindToCategory(kind: FeedbackKind): FeedbackGatewayCategory {
  if (kind === 'ux') return 'polish';
  if (kind === 'feature') return 'feature';
  return 'bug';
}

export function getFileExtension(filename: string): string {
  const base = filename.trim().toLowerCase();
  const dotIndex = base.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === base.length - 1) return '';
  return base.slice(dotIndex);
}

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) {
    return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1).replace(/\.0$/, '')} KB`;
  }
  const mb = kb / 1024;
  return `${mb.toFixed(2).replace(/\.?0+$/, '')} MB`;
}

/**
 * 前端文本日志脱敏：擦除常见本机用户目录路径与高频 API / GitHub / npm Token。
 */
export function sanitizeLogText(raw: string): string {
  return raw
    .replace(/\/Users\/[^/\s"'`<>()[\]{}]+/g, '/Users/<redacted>')
    .replace(/\/home\/[^/\s"'`<>()[\]{}]+/g, '/home/<redacted>')
    .replace(/([A-Za-z]:\\Users\\)[^\\\s"'`<>()[\]{}]+/g, '$1<redacted>')
    .replace(/([A-Za-z]:\/Users\/)[^/\s"'`<>()[\]{}]+/g, '$1<redacted>')
    .replace(/\bgithub_pat_[A-Za-z0-9_-]{4,}/g, '[REDACTED_TOKEN]')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr|npm)_[A-Za-z0-9_-]{4,}/g, '[REDACTED_TOKEN]')
    .replace(/\bsk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{6,}/g, '[REDACTED_TOKEN]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_TOKEN]')
    .replace(/([?&](?:api_?key|key)=)[^&\s"'`<>()[\]{}#]+/gi, '$1[REDACTED_TOKEN]')
    .replace(/\b(x-(?:goog-)?api-key\s*[:=]\s*)[^\s"'`<>()[\]{},;]+/gi, '$1[REDACTED_TOKEN]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi, 'Bearer [REDACTED_TOKEN]');
}

export function classifyFeedbackFile(
  file: Pick<File, 'name' | 'type'>,
): { ok: true; kind: 'image' | 'text'; mime: string } | { ok: false; error: string } {
  const name = file.name || 'unnamed';
  const ext = getFileExtension(name);
  const mime = (file.type || '').toLowerCase().trim();

  if (mime === 'image/svg+xml' || ext === '.svg') {
    return {
      ok: false,
      error: `不支持 SVG 文件「${name}」，请上传 PNG / JPEG / WebP / GIF 图片或文本日志。`,
    };
  }

  if (ALLOWED_IMAGE_MIMES.has(mime)) {
    if (ext && !ALLOWED_IMAGE_EXTS.has(ext)) {
      return {
        ok: false,
        error: `不支持的文件类型「${name}」，仅支持 PNG / JPEG / WebP / GIF 图片与 .txt / .log / .md / .json 日志。`,
      };
    }
    return { ok: true, kind: 'image', mime };
  }

  if (!mime && ALLOWED_IMAGE_EXTS.has(ext)) {
    return { ok: true, kind: 'image', mime: EXT_TO_MIME[ext] ?? 'image/png' };
  }

  if (ALLOWED_TEXT_EXTS.has(ext)) {
    if (
      mime &&
      (mime.startsWith('image/') ||
        mime.startsWith('video/') ||
        mime.startsWith('audio/') ||
        mime.includes('msdownload') ||
        mime.includes('executable'))
    ) {
      return {
        ok: false,
        error: `不支持的文件类型「${name}」，请确认上传纯文本日志。`,
      };
    }
    return { ok: true, kind: 'text', mime: mime || EXT_TO_MIME[ext] || 'text/plain' };
  }

  return {
    ok: false,
    error: `不支持的文件类型「${name}」，仅支持 PNG / JPEG / WebP / GIF 图片与 .txt / .log / .md / .json 日志。`,
  };
}

async function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('读取文本文件失败'));
    reader.readAsText(file);
  });
}

function replaceFileExtension(name: string, nextExt: string): string {
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx <= 0) return `${name}.${nextExt}`;
  return `${name.slice(0, dotIdx)}.${nextExt}`;
}

async function loadDrawableImage(
  file: File,
): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void; cleanup: () => void } | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
        cleanup: () => {
          if (typeof bitmap.close === 'function') bitmap.close();
        },
      };
    } catch {
      // 回退到 HTMLImageElement
    }
  }

  if (
    typeof Image === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return null;
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      const timer = setTimeout(() => {
        el.onload = null;
        el.onerror = null;
        reject(new Error('Image load timeout'));
      }, 4000);
      el.onload = () => {
        clearTimeout(timer);
        resolve(el);
      };
      el.onerror = () => {
        clearTimeout(timer);
        reject(new Error('Image load failed'));
      };
      el.src = objectUrl;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      cleanup: () => {
        if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(objectUrl);
      },
    };
  } catch {
    if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(objectUrl);
    return null;
  }
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality?: number,
): Promise<Blob | null> {
  if (typeof canvas.toBlob !== 'function') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), type, quality);
    } catch {
      resolve(null);
    }
  });
}

function createCanvas2DContext(
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    if (typeof canvas.getContext !== 'function' || typeof canvas.toBlob !== 'function') {
      return null;
    }
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    return { canvas, ctx };
  } catch {
    return null;
  }
}

/**
 * 若图片体积超过 1.8 MB 且非 GIF，尝试通过 Canvas 等比压缩至最大宽 1920px（优先 WebP，回退 JPEG）。
 * 若运行环境不支持 Canvas（如 jsdom），优雅回退保留原图。
 */
export async function compressImageIfNeeded(
  file: File,
): Promise<{ file: File; compressed: boolean }> {
  const mime = (file.type || '').toLowerCase();
  const ext = getFileExtension(file.name);
  if (file.size <= IMAGE_COMPRESS_THRESHOLD_BYTES || mime === 'image/gif' || ext === '.gif') {
    return { file, compressed: false };
  }
  // 先探测 Canvas 2D 是否可用，避免在无图形上下文环境（如 jsdom）中无效解码图片
  if (!createCanvas2DContext(1, 1)) {
    return { file, compressed: false };
  }

  const drawable = await loadDrawableImage(file);
  if (!drawable || drawable.width <= 0 || drawable.height <= 0) {
    return { file, compressed: false };
  }

  try {
    const scale =
      drawable.width > MAX_IMAGE_COMPRESS_WIDTH ? MAX_IMAGE_COMPRESS_WIDTH / drawable.width : 1;
    const targetW = Math.max(1, Math.round(drawable.width * scale));
    const targetH = Math.max(1, Math.round(drawable.height * scale));

    const surface = createCanvas2DContext(targetW, targetH);
    if (!surface) {
      return { file, compressed: false };
    }
    const { canvas, ctx } = surface;
    drawable.draw(ctx, targetW, targetH);

    let blob = await canvasToBlob(canvas, 'image/webp', 0.84);
    let outMime = 'image/webp';
    let outExt = 'webp';

    if (!blob || blob.type !== 'image/webp' || blob.size >= file.size) {
      const jpegBlob = await canvasToBlob(canvas, 'image/jpeg', 0.84);
      if (jpegBlob && (!blob || jpegBlob.size < blob.size)) {
        blob = jpegBlob;
        outMime = 'image/jpeg';
        outExt = 'jpg';
      }
    }

    if (!blob || blob.size <= 0 || blob.size >= file.size) {
      return { file, compressed: false };
    }

    const nextName = replaceFileExtension(file.name || 'screenshot', outExt);
    const compressedFile = new File([blob], nextName, {
      type: blob.type || outMime,
      lastModified: file.lastModified || Date.now(),
    });
    return { file: compressedFile, compressed: true };
  } catch {
    return { file, compressed: false };
  } finally {
    drawable.cleanup();
  }
}

export function createAttachmentPreviewUrl(file: File): string | undefined {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return undefined;
  }
  try {
    return URL.createObjectURL(file);
  } catch {
    return undefined;
  }
}

export function revokeAttachmentPreviewUrl(item: Pick<FeedbackAttachmentItem, 'previewUrl'>): void {
  if (
    item.previewUrl &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    try {
      URL.revokeObjectURL(item.previewUrl);
    } catch {
      // ignore revoke errors
    }
  }
}

export async function processFeedbackFiles(
  incomingFiles: readonly File[],
  existing: readonly FeedbackAttachmentItem[],
): Promise<{ added: FeedbackAttachmentItem[]; errors: string[] }> {
  const added: FeedbackAttachmentItem[] = [];
  const errors: string[] = [];

  let currentCount = existing.length;
  let currentTotalBytes = existing.reduce((sum, item) => sum + item.size, 0);

  if (incomingFiles.length > 0 && currentCount >= MAX_FEEDBACK_ATTACHMENTS) {
    return {
      added: [],
      errors: [`最多支持 ${MAX_FEEDBACK_ATTACHMENTS} 个附件，请先移除已有附件后再添加。`],
    };
  }

  for (const rawFile of incomingFiles) {
    if (currentCount >= MAX_FEEDBACK_ATTACHMENTS) {
      errors.push(`最多支持 ${MAX_FEEDBACK_ATTACHMENTS} 个附件，超出的文件已忽略。`);
      break;
    }

    const classified = classifyFeedbackFile(rawFile);
    if (!classified.ok) {
      errors.push(classified.error);
      continue;
    }

    if (classified.kind === 'text') {
      if (rawFile.size > MAX_TEXT_FILE_BYTES) {
        errors.push(
          `文本日志「${rawFile.name}」（${formatAttachmentSize(rawFile.size)}）超过 100 KB 上限。`,
        );
        continue;
      }

      let rawText = '';
      try {
        rawText = await readFileAsText(rawFile);
      } catch {
        errors.push(`无法读取文本日志「${rawFile.name}」，请确认文件未损坏。`);
        continue;
      }

      const sanitizedContent = sanitizeLogText(rawText);
      const sanitizedFile = new File([sanitizedContent], rawFile.name, {
        type: classified.mime,
        lastModified: rawFile.lastModified || Date.now(),
      });

      if (currentTotalBytes + sanitizedFile.size > MAX_TOTAL_ATTACHMENTS_BYTES) {
        errors.push(`加入「${rawFile.name}」后附件总大小将超过 10 MB 上限。`);
        continue;
      }

      added.push({
        id: createAttachmentId(),
        kind: 'text',
        file: sanitizedFile,
        name: sanitizedFile.name,
        size: sanitizedFile.size,
        originalSize: rawFile.size,
        compressed: false,
        sanitizedContent,
      });
      currentCount += 1;
      currentTotalBytes += sanitizedFile.size;
      continue;
    }

    // 图片处理：先尝试超过 1.8 MB 的自动压缩，再做 4 MB 单文件与 10 MB 总大小校验
    const originalSize = rawFile.size;
    const { file: finalFile, compressed } = await compressImageIfNeeded(rawFile);

    if (finalFile.size > MAX_IMAGE_FILE_BYTES) {
      errors.push(
        `图片「${rawFile.name}」（${formatAttachmentSize(finalFile.size)}）超过 4 MB 上限，请裁剪或压缩后重试。`,
      );
      continue;
    }

    if (currentTotalBytes + finalFile.size > MAX_TOTAL_ATTACHMENTS_BYTES) {
      errors.push(`加入「${finalFile.name}」后附件总大小将超过 10 MB 上限。`);
      continue;
    }

    added.push({
      id: createAttachmentId(),
      kind: 'image',
      file: finalFile,
      name: finalFile.name,
      size: finalFile.size,
      originalSize,
      compressed,
      previewUrl: createAttachmentPreviewUrl(finalFile),
    });
    currentCount += 1;
    currentTotalBytes += finalFile.size;
  }

  return { added, errors };
}

function nextScreenshotName(mime: string, usedNames: Set<string>): string {
  const ext = MIME_TO_EXT[mime.toLowerCase()] || 'png';
  let idx = 1;
  while (
    usedNames.has(`screenshot-${idx}.png`) ||
    usedNames.has(`screenshot-${idx}.jpg`) ||
    usedNames.has(`screenshot-${idx}.webp`) ||
    usedNames.has(`screenshot-${idx}.gif`) ||
    usedNames.has(`screenshot-${idx}.${ext}`)
  ) {
    idx += 1;
  }
  const name = `screenshot-${idx}.${ext}`;
  usedNames.add(name);
  return name;
}

/**
 * 从剪贴板 paste 事件中提取图片文件并命名为 screenshot-1.png / screenshot-2.png。
 * 若剪贴板只包含纯文本（无任何 image/* 文件），返回空数组，调用方绝不拦截默认粘贴。
 */
export function extractPastedImages(
  clipboardData: DataTransfer | null | undefined,
  existingNames: readonly string[],
): File[] {
  if (!clipboardData) return [];

  const rawImages: File[] = [];
  if (clipboardData.items && clipboardData.items.length > 0) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === 'file' && (item.type || '').toLowerCase().startsWith('image/')) {
        const f = item.getAsFile();
        if (f) rawImages.push(f);
      }
    }
  }

  if (rawImages.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    for (const file of Array.from(clipboardData.files)) {
      if ((file.type || '').toLowerCase().startsWith('image/')) {
        rawImages.push(file);
      }
    }
  }

  if (rawImages.length === 0) return [];

  const usedNames = new Set(existingNames.map((n) => n.toLowerCase()));
  return rawImages.map((file) => {
    const mime = (file.type || 'image/png').toLowerCase();
    if (mime === 'image/svg+xml') {
      // 保留 SVG 类型让上游统一校验拦截，不误改成 .png
      return file;
    }
    const nextName = nextScreenshotName(mime, usedNames);
    return new File([file], nextName, {
      type: mime,
      lastModified: file.lastModified || Date.now(),
    });
  });
}

async function convertImageFileToPngBlob(file: File): Promise<Blob | null> {
  if ((file.type || '').toLowerCase() === 'image/png') {
    return file;
  }
  if (!createCanvas2DContext(1, 1)) return null;
  const drawable = await loadDrawableImage(file);
  if (!drawable || drawable.width <= 0 || drawable.height <= 0) return null;
  try {
    const surface = createCanvas2DContext(drawable.width, drawable.height);
    if (!surface) return null;
    drawable.draw(surface.ctx, drawable.width, drawable.height);
    return await canvasToBlob(surface.canvas, 'image/png');
  } catch {
    return null;
  } finally {
    drawable.cleanup();
  }
}

/**
 * 将图片写入系统剪贴板，供降级模式下前往 GitHub Issue 后直接 ⌘+V / Ctrl+V 贴图。
 */
export async function copyImageFileToClipboard(
  file: File,
): Promise<{ ok: boolean; error?: string }> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard ||
    typeof navigator.clipboard.write !== 'function' ||
    typeof ClipboardItem === 'undefined'
  ) {
    return {
      ok: false,
      error: '当前浏览器环境不支持一键复制图片，请直接将图片拖入 GitHub 编辑器。',
    };
  }

  try {
    const mime = (file.type || 'image/png').toLowerCase();
    if (mime === 'image/png') {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': file })]);
      return { ok: true };
    }

    const pngBlob = await convertImageFileToPngBlob(file);
    if (pngBlob) {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      return { ok: true };
    }

    await navigator.clipboard.write([new ClipboardItem({ [mime]: file })]);
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: '复制图片失败，请检查剪贴板权限或直接将图片拖入 GitHub 编辑器。',
    };
  }
}

function safeTrimToLength(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  let end = maxLen;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end).trimEnd();
}

export function deriveGatewayTitleAndBody(
  rawTitle: string,
  rawDescription: string,
): { title: string; body: string } {
  const cleanTitle = rawTitle.replace(/\s+/g, ' ').trim();
  const cleanDesc = rawDescription.trim();

  let title = cleanTitle;
  if (!title && cleanDesc) {
    const firstNonEmptyLine =
      cleanDesc
        .split(/\r?\n/)
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .find(Boolean) ?? cleanDesc.replace(/\s+/g, ' ').trim();
    title = safeTrimToLength(firstNonEmptyLine, AUTO_TITLE_MAX_LENGTH);
  }

  const body = cleanDesc || title;

  return {
    title: safeTrimToLength(title, MAX_GATEWAY_TITLE_LENGTH),
    body: safeTrimToLength(body, MAX_GATEWAY_BODY_LENGTH),
  };
}

export interface SubmitFeedbackToGatewayInput {
  endpoint: string;
  kind: FeedbackKind;
  title: string;
  description: string;
  includeEnv: boolean;
  envText: string;
  website?: string;
  attachments: readonly FeedbackAttachmentItem[];
  fetchImpl?: typeof fetch;
}

export async function submitFeedbackToGateway(
  input: SubmitFeedbackToGatewayInput,
): Promise<FeedbackGatewayResult> {
  const fetchFn = input.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return {
      ok: false,
      error: '当前运行环境不支持网络请求，请改用 GitHub 手动提交。',
      code: 'FETCH_UNAVAILABLE',
    };
  }

  const { title, body } = deriveGatewayTitleAndBody(input.title, input.description);
  const category = mapFeedbackKindToCategory(input.kind);

  const formData = new FormData();
  formData.append('category', category);
  formData.append('title', title);
  formData.append('body', body);

  if (input.includeEnv) {
    const envTrimmed = safeTrimToLength(input.envText.trim(), MAX_GATEWAY_ENV_LENGTH);
    if (envTrimmed) {
      formData.append('environment', envTrimmed);
    }
  }

  formData.append('website', input.website ?? '');

  for (const item of input.attachments.slice(0, MAX_FEEDBACK_ATTACHMENTS)) {
    formData.append('attachments', item.file, item.name);
  }

  let response: Response;
  try {
    response = await fetchFn(input.endpoint, {
      method: 'POST',
      body: formData,
    });
  } catch {
    return {
      ok: false,
      error: '网络连接失败，无法到达反馈网关。已保留你的输入与附件，请重试或改用 GitHub 手动提交。',
      code: 'NETWORK_ERROR',
    };
  }

  let payload: Record<string, unknown> | null = null;
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch {
    payload = null;
  }

  if (
    (response.status === 200 || response.status === 201 || response.ok) &&
    payload &&
    payload.ok === true &&
    typeof payload.issueNumber === 'number' &&
    typeof payload.issueUrl === 'string' &&
    /^https:\/\//i.test(payload.issueUrl)
  ) {
    return {
      ok: true,
      issueNumber: payload.issueNumber,
      issueUrl: payload.issueUrl,
      uploadedImagesCount:
        typeof payload.uploadedImagesCount === 'number' ? payload.uploadedImagesCount : 0,
    };
  }

  const serverError = typeof payload?.error === 'string' ? payload.error.trim() : '';
  const serverCode = typeof payload?.code === 'string' ? payload.code.trim() : undefined;

  if (response.status === 429 || serverCode === 'RATE_LIMITED') {
    return {
      ok: false,
      error:
        serverError ||
        '提交过于频繁，已触发限流保护。你的内容与附件均已保留，可稍后再试或改用 GitHub 手动提交。',
      code: serverCode ?? 'RATE_LIMITED',
      status: response.status,
    };
  }

  if (response.status >= 500) {
    return {
      ok: false,
      error:
        serverError ||
        '反馈服务暂时不可用，已保留你的输入与附件，请稍后重试或改用 GitHub 手动提交。',
      code: serverCode ?? 'SERVER_ERROR',
      status: response.status,
    };
  }

  return {
    ok: false,
    error: serverError || `提交失败（HTTP ${response.status}），可改用 GitHub 手动提交。`,
    code: serverCode,
    status: response.status,
  };
}
