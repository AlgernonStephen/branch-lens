import type { Category, ImageAttachment, ImageFormat, LogAttachment, ValidationResult } from './types';

const MAX_FILE_SIZE = 4 * 1024 * 1024;
const MAX_ATTACHMENTS_SIZE = 10 * 1024 * 1024;
const MAX_LOG_SIZE = 100 * 1024;
const LOG_EXTENSIONS = /\.(?:txt|log|md|json)$/i;
const utf8 = new TextDecoder('utf-8', { fatal: true });

const EXECUTABLE_OR_ARCHIVE_SIGNATURES = [
    [0x4d, 0x5a],
    [0x7f, 0x45, 0x4c, 0x46],
    [0xfe, 0xed, 0xfa, 0xce],
    [0xce, 0xfa, 0xed, 0xfe],
    [0xfe, 0xed, 0xfa, 0xcf],
    [0xcf, 0xfa, 0xed, 0xfe],
    [0xca, 0xfe, 0xba, 0xbe],
    [0xbe, 0xba, 0xfe, 0xca],
    [0xca, 0xfe, 0xba, 0xbf],
    [0xbf, 0xba, 0xfe, 0xca],
    [0x50, 0x4b, 0x03, 0x04],
    [0x50, 0x4b, 0x05, 0x06],
    [0x50, 0x4b, 0x07, 0x08],
];

export function sanitizeSensitiveText(text: string): string {
    return text
        .replace(/\b(x-(?:goog-)?api-key\s*[:=]\s*)[^\s"'`<>()[\]{},;]+/gi, '$1[REDACTED]')
        .replace(/([?&](?:api_?key|key)=)[^&\s"'`<>()[\]{}#]+/gi, '$1[REDACTED]')
        .replace(/(\/(?:Users|home)\/)[^/\s"'`<>]+/g, '$1<redacted>')
        .replace(/[A-Za-z]:(\\{1,2})Users\1[^\\\s"'`<>]+/gi, (_match, separator: string) =>
            'C:' + separator + 'Users' + separator + '<redacted>')
        .replace(
            /Bearer\s+[A-Za-z0-9._-]{16,}|gh[pous]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{12,}|npm_[A-Za-z0-9_]+|AIza[0-9A-Za-z_-]{20,}/gi,
            '[REDACTED]',
        );
}

function cleanFileName(name: string): string {
    const baseName = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
    const clean = sanitizeSensitiveText(baseName)
        .replace(/[<>\u0000-\u001F\u007F\u2028\u2029]/gu, '')
        .trim()
        .slice(0, 150);
    return clean && clean !== '.' && clean !== '..' ? clean : '附件';
}

function textField(form: FormData, name: string): string | undefined {
    const [value, duplicate] = form.getAll(name);
    if (duplicate !== undefined || (value !== undefined && typeof value !== 'string')) {
        return undefined;
    }
    return value?.trim().replace(/\r\n?/g, '\n') ?? '';
}

function normalizeCategory(value: string | undefined): Category | undefined {
    if (value === 'ux') return 'polish';
    if (value === 'bug' || value === 'feature' || value === 'polish') return value;
    return undefined;
}

function hasSignature(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
    return signature.every((byte, i) => bytes[offset + i] === byte);
}

function imageFormat(bytes: Uint8Array): ImageFormat | undefined {
    if (hasSignature(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
        return { ext: 'png', mime: 'image/png' };
    }
    if (hasSignature(bytes, [0xff, 0xd8, 0xff])) {
        return { ext: 'jpg', mime: 'image/jpeg' };
    }
    if (hasSignature(bytes, [0x52, 0x49, 0x46, 0x46]) && hasSignature(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
        return { ext: 'webp', mime: 'image/webp' };
    }
    if (hasSignature(bytes, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
        return { ext: 'gif', mime: 'image/gif' };
    }
    return undefined;
}

function isActiveDocument(text: string): boolean {
    let start = text.trimStart();
    while (start.startsWith('<!--') || /^<\?xml\b/i.test(start)) {
        const isComment = start.startsWith('<!--');
        const end = start.indexOf(isComment ? '-->' : '?>');
        if (end === -1) break;
        start = start.slice(end + (isComment ? 3 : 2)).trimStart();
    }
    return /^(?:#!|<!doctype\b|<(?:svg|html|head|body|script|iframe|frameset|object|embed|link|meta|style|div|main|section|img|form|input)\b)/i.test(start);
}

export async function validateForm(form: FormData): Promise<ValidationResult> {
    if (form.getAll('website').some(value => typeof value !== 'string' || value.trim().length > 0)) {
        return { ok: false, status: 400, error: '请求无效。', code: 'INVALID_REQUEST' };
    }

    const category = normalizeCategory(textField(form, 'category'));
    const title = textField(form, 'title')?.replace(/\s+/gu, space => /[\r\n\u2028\u2029]/u.test(space) ? ' ' : space);
    const body = textField(form, 'body');
    const environment = textField(form, 'environment');
    const turnstileToken = textField(form, 'turnstileToken');

    if (!category || !title || title.length > 160 || !body || body.length > 6000
        || environment === undefined || environment.length > 1500 || turnstileToken === undefined) {
        return { ok: false, status: 400, error: '请检查反馈分类、标题和描述的格式及长度。', code: 'INVALID_REQUEST' };
    }

    const files = form.getAll('attachments');
    if (files.length > 4 || files.some(file => typeof file === 'string')) {
        return { ok: false, status: 400, error: '附件须为文件，最多可提交 4 个。', code: 'INVALID_REQUEST' };
    }

    const unsupported: ValidationResult = {
        ok: false,
        status: 415,
        error: '附件须为支持的图片或 UTF-8 文本日志。',
        code: 'UNSUPPORTED_ATTACHMENT',
    };
    const attachments = files.filter(file => typeof file !== 'string');
    if (attachments.some(file => file.size > MAX_FILE_SIZE)
        || attachments.reduce((total, file) => total + file.size, 0) > MAX_ATTACHMENTS_SIZE) {
        return { ok: false, status: 413, error: '单个附件不得超过 4 MB，附件合计不得超过 10 MB。', code: 'PAYLOAD_TOO_LARGE' };
    }

    const images: ImageAttachment[] = [];
    const logs: LogAttachment[] = [];

    for (const file of attachments) {
        const signature = new Uint8Array(await file.slice(0, 12).arrayBuffer());
        const format = imageFormat(signature);
        const name = cleanFileName(file.name);
        if (format) {
            images.push({ ...format, name, file });
            continue;
        }

        if (!LOG_EXTENSIONS.test(file.name)
            || EXECUTABLE_OR_ARCHIVE_SIGNATURES.some(candidate => hasSignature(signature, candidate))) {
            return unsupported;
        }
        if (file.size > MAX_LOG_SIZE) {
            return { ok: false, status: 413, error: '单个文本日志不得超过 100 KB。', code: 'PAYLOAD_TOO_LARGE' };
        }

        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.includes(0)) return unsupported;
        let text: string;
        try {
            text = utf8.decode(bytes);
        } catch {
            return unsupported;
        }
        if (isActiveDocument(text)) return unsupported;

        logs.push({ name, text: sanitizeSensitiveText(text).replace(/\r\n?/g, '\n') });
    }

    return {
        ok: true,
        submission: {
            feedback: {
                category,
                title: sanitizeSensitiveText(title).slice(0, 160),
                body: sanitizeSensitiveText(body),
                environment: sanitizeSensitiveText(environment),
                images,
                logs,
            },
            turnstileToken,
        },
    };
}
