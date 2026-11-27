import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { BoundingBox, PickedElement } from '../types.js';

/**
 * 后端与注入脚本共享的样式白名单：仅采集布局、排版与配色关键样式，避免携带无关计算属性。
 */
export const PICKED_ELEMENT_STYLE_WHITELIST = [
    'display',
    'position',
    'width',
    'height',
    'margin',
    'padding',
    'font-size',
    'font-weight',
    'line-height',
    'color',
    'background-color',
    'background',
    'border-radius',
    'flex-direction',
    'justify-content',
    'align-items',
    'gap',
    'grid-template-columns',
    'grid-template-rows',
    'z-index'
] as const;

const STYLE_WHITELIST_SET = new Set<string>(PICKED_ELEMENT_STYLE_WHITELIST);
const SENSITIVE_TAGS = new Set<string>(['input', 'textarea', 'select', 'option', 'optgroup']);
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/g;
const URI_OR_DRIVE_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const MAX_PICKED_ELEMENTS = 20;
const MAX_SELECTOR_LENGTH = 240;
const MAX_DOM_PATH_LENGTH = 400;
const MAX_STYLE_VALUE_LENGTH = 120;
const MAX_SOURCE_FILE_LENGTH = 512;
const MAX_COMPONENT_LENGTH = 80;
export const PICKED_TEXT_MAX_LENGTH = 80;

function stripControlChars(input: string): string {
    return input.replace(CONTROL_CHAR_PATTERN, ' ').replace(/\s+/g, ' ').trim();
}

function truncateCodePoints(input: string, maxLen: number): string {
    const chars = Array.from(input);
    return chars.length <= maxLen ? input : chars.slice(0, maxLen).join('');
}

function isInsideRoot(candidateReal: string, rootReal: string): boolean {
    const normalizedRoot = rootReal.endsWith(path.sep) ? rootReal.slice(0, -1) : rootReal;
    return candidateReal.startsWith(`${normalizedRoot}${path.sep}`);
}

function isSameOrInsideRoot(candidateReal: string, rootReal: string): boolean {
    const normalizedRoot = rootReal.endsWith(path.sep) ? rootReal.slice(0, -1) : rootReal;
    return candidateReal === normalizedRoot || candidateReal.startsWith(`${normalizedRoot}${path.sep}`);
}

/**
 * 纯词法校验来自页面的不可信源码路径：
 * - 必须是相对路径（拒绝任何绝对路径、UNC、盘符、URI 协议）；
 * - 拒绝 `..` 路径穿越段、空字节与控制字符；
 * - 规范化为 POSIX 风格的相对路径（如 `src/components/Button.tsx`）。
 */
export function normalizeRelativeSourcePath(raw: unknown): string | null {
    if (typeof raw !== 'string')
        return null;
    if (!raw || raw.length > MAX_SOURCE_FILE_LENGTH)
        return null;
    if (CONTROL_CHAR_PATTERN.test(raw))
        return null;

    const trimmed = raw.trim();
    if (!trimmed)
        return null;
    if (trimmed.startsWith('/') || trimmed.startsWith('\\') || path.isAbsolute(trimmed))
        return null;
    if (URI_OR_DRIVE_PATTERN.test(trimmed))
        return null;

    const unified = trimmed.replace(/\\/g, '/');
    const rawSegments = unified.split('/');
    const cleanSegments: string[] = [];
    for (const seg of rawSegments) {
        if (!seg || seg === '.')
            continue;
        if (seg === '..')
            return null;
        cleanSegments.push(seg);
    }

    if (cleanSegments.length === 0)
        return null;

    const relPosix = path.posix.normalize(cleanSegments.join('/'));
    if (!relPosix || relPosix === '.' || relPosix === '..' || relPosix.startsWith('../') || relPosix.startsWith('/')) {
        return null;
    }
    return relPosix;
}

/**
 * 检查相对路径 `relPosix` 在给定 `rootDir` 下解析（含符号链接）后是否严格保持在 `rootDir` 之内：
 * - 任意路径段为符号链接时，必须经 `fs.realpath` 成功解析且落于 `rootReal` 之内；悬空/不可解析软链直接拒绝；
 * - 遇到 `ENOENT`（例如目标分支尚未检出或新建文件）时，必须先经 `fs.realpath` 确认最长存在祖先在 `rootReal` 内，
 *   且剩余后缀不含 `..`、解析结果严格落于 `rootReal` 之内。
 */
async function verifyContainedInRoot(relPosix: string, rootDir: string): Promise<boolean> {
    let rootReal: string;
    try {
        rootReal = await fs.realpath(rootDir);
    }
    catch {
        return false;
    }

    const segments = relPosix.split('/');
    let current = rootReal;
    let deepestExisting = rootReal;

    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        if (!seg || seg === '.' || seg === '..') {
            return false;
        }
        current = path.join(current, seg);
        let stat;
        try {
            stat = await fs.lstat(current);
        }
        catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code === 'ENOENT') {
                // 仅在最长存在祖先已 realpath 确认位于 rootReal 内（或即 rootReal）且剩余后缀无 `..` 时放行
                let realAncestor: string;
                try {
                    realAncestor = await fs.realpath(deepestExisting);
                }
                catch {
                    return false;
                }
                if (!isSameOrInsideRoot(realAncestor, rootReal)) {
                    return false;
                }
                const remaining = segments.slice(i);
                if (remaining.some(s => !s || s === '.' || s === '..')) {
                    return false;
                }
                const resolvedTail = path.resolve(realAncestor, ...remaining);
                return isInsideRoot(resolvedTail, rootReal);
            }
            return false;
        }

        if (stat.isSymbolicLink()) {
            // 悬空或不可解析的软链直接拒绝，绝不做词法 readlink 兜底
            let targetReal: string;
            try {
                targetReal = await fs.realpath(current);
            }
            catch {
                return false;
            }
            if (!isInsideRoot(targetReal, rootReal)) {
                return false;
            }
        }
        deepestExisting = current;
    }

    try {
        const finalReal = await fs.realpath(current);
        return isInsideRoot(finalReal, rootReal);
    }
    catch {
        return false;
    }
}

export async function sanitizePickedSource(
    raw: unknown,
    allowedRoots: readonly string[]
): Promise<PickedElement['source'] | undefined> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return undefined;
    }
    const obj = raw as Record<string, unknown>;
    const relPosix = normalizeRelativeSourcePath(obj.file);
    if (!relPosix) {
        return undefined;
    }

    const lineNum = typeof obj.line === 'number' ? Math.floor(obj.line) : Number.parseInt(String(obj.line ?? ''), 10);
    if (!Number.isFinite(lineNum) || lineNum < 1 || lineNum > 1_000_000) {
        return undefined;
    }

    const roots = allowedRoots.filter((r): r is string => typeof r === 'string' && r.trim().length > 0);
    if (roots.length > 0) {
        let contained = false;
        for (const rootDir of roots) {
            if (await verifyContainedInRoot(relPosix, rootDir)) {
                contained = true;
                break;
            }
        }
        if (!contained) {
            return undefined;
        }
    }

    const result: NonNullable<PickedElement['source']> = {
        file: relPosix,
        line: lineNum
    };

    if (obj.column !== undefined && obj.column !== null && obj.column !== '') {
        const colNum = typeof obj.column === 'number' ? Math.floor(obj.column) : Number.parseInt(String(obj.column), 10);
        if (Number.isFinite(colNum) && colNum >= 1 && colNum <= 100_000) {
            result.column = colNum;
        }
    }

    if (typeof obj.component === 'string') {
        const cleanComponent = stripControlChars(obj.component).replace(/[`\r\n]/g, '').slice(0, MAX_COMPONENT_LENGTH);
        if (cleanComponent) {
            result.component = cleanComponent;
        }
    }

    return result;
}

function sanitizeRect(raw: unknown): BoundingBox {
    const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const readNum = (v: unknown, min: number, max: number) => {
        const n = typeof v === 'number' ? v : Number(v);
        if (!Number.isFinite(n))
            return 0;
        return Math.round(Math.max(min, Math.min(max, n)));
    };
    return {
        x: readNum(obj.x, -100_000, 100_000),
        y: readNum(obj.y, -100_000, 100_000),
        width: readNum(obj.width, 0, 100_000),
        height: readNum(obj.height, 0, 100_000)
    };
}

function sanitizeStyles(raw: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return out;
    }
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        const key = k.toLowerCase();
        if (!STYLE_WHITELIST_SET.has(key))
            continue;
        if (typeof v !== 'string')
            continue;
        const cleanVal = stripControlChars(v).slice(0, MAX_STYLE_VALUE_LENGTH);
        if (cleanVal) {
            out[key] = cleanVal;
        }
    }
    return out;
}

/**
 * 对来自预览页的点选元素数组做严格净化：
 * - 校验 `source.file` 为仓库/worktree 内的安全相对路径（不合法则丢弃 `source`，保留选择器与样式）；
 * - 样式仅保留白名单属性；
 * - 文本截断至 80 字，并强制清空表单敏感元素（input/textarea/select 及 password）的文本内容。
 */
export async function sanitizePickedElements(
    raw: unknown,
    allowedRoots: readonly string[]
): Promise<PickedElement[]> {
    if (!Array.isArray(raw) || raw.length === 0) {
        return [];
    }
    const out: PickedElement[] = [];
    for (const entry of raw.slice(0, MAX_PICKED_ELEMENTS)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            continue;
        }
        const obj = entry as Record<string, unknown>;
        const selector = typeof obj.selector === 'string'
            ? stripControlChars(obj.selector).slice(0, MAX_SELECTOR_LENGTH)
            : '';
        if (!selector) {
            continue;
        }

        const rawTag = typeof obj.tag === 'string' ? stripControlChars(obj.tag).toLowerCase() : '';
        const tag = /^[a-z][a-z0-9-]*$/.test(rawTag) ? rawTag.slice(0, 40) : 'element';

        const domPath = typeof obj.domPath === 'string' && stripControlChars(obj.domPath)
            ? stripControlChars(obj.domPath).slice(0, MAX_DOM_PATH_LENGTH)
            : selector;

        const isSensitive = SENSITIVE_TAGS.has(tag)
            || /type\s*=\s*["']?password["']?/i.test(selector)
            || /type\s*=\s*["']?password["']?/i.test(domPath);
        const rawText = !isSensitive && typeof obj.text === 'string' ? stripControlChars(obj.text) : '';
        const text = truncateCodePoints(rawText, PICKED_TEXT_MAX_LENGTH);

        const styles = sanitizeStyles(obj.styles);
        const rect = sanitizeRect(obj.rect);
        const source = await sanitizePickedSource(obj.source, allowedRoots);

        out.push({
            selector,
            domPath,
            tag,
            text,
            rect,
            styles,
            ...(source ? { source } : {})
        });
    }
    return out;
}
