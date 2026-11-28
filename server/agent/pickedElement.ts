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
const CONTROLS = /[\u0000-\u001f\u007f]/;
export const PICKED_TEXT_MAX_LENGTH = 80;

function cleanText(value: unknown, max: number): string {
    if (typeof value !== 'string') return '';
    const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    return Array.from(text).slice(0, max).join('');
}

export function normalizeRelativeSourcePath(raw: unknown): string | null {
    if (typeof raw !== 'string' || raw.length > 512 || CONTROLS.test(raw)) return null;
    const file = raw.trim().replace(/\\/g, '/');
    if (!file || /^(?:\/|[a-z][a-z\d+.-]*:)/i.test(file) || file.split('/').includes('..')) return null;
    const normalized = path.posix.normalize(file);
    return normalized === '.' ? null : normalized;
}

function parseSource(raw: unknown): PickedElement['source'] {
    if (!raw || typeof raw !== 'object' || !('file' in raw) || !('line' in raw)) return;
    const file = normalizeRelativeSourcePath(raw.file);
    const line = Number(raw.line);
    if (!file || !Number.isInteger(line) || line < 1 || line > 1_000_000) return;
    const column = 'column' in raw ? Number(raw.column) : 0;
    const component = 'component' in raw ? cleanText(raw.component, 80).replaceAll('`', '') : '';
    return {
        file, line,
        ...(Number.isInteger(column) && column > 0 && column <= 100_000 ? { column } : {}),
        ...(component ? { component } : {})
    };
}

function sanitizeRect(raw: unknown): BoundingBox {
    const obj = (raw ?? {}) as Partial<BoundingBox>;
    const coordinate = (value: unknown, min: number) => {
        const n = Number(value);
        return Number.isFinite(n) ? Math.round(Math.max(min, Math.min(100_000, n))) : 0;
    };
    return {
        x: coordinate(obj.x, -100_000), y: coordinate(obj.y, -100_000),
        width: coordinate(obj.width, 0), height: coordinate(obj.height, 0)
    };
}

export function parsePickedElements(raw: unknown): PickedElement[] {
    if (!Array.isArray(raw)) return [];
    const out: PickedElement[] = [];
    for (const entry of raw.slice(0, 20)) {
        if (!entry || typeof entry !== 'object') continue;
        const selector = cleanText(entry.selector, 240);
        if (!selector) continue;
        const domPath = cleanText(entry.domPath, 400) || selector;
        const tagName = cleanText(entry.tag, 40).toLowerCase();
        const tag = /^[a-z][a-z0-9-]*$/.test(tagName) ? tagName : 'element';
        const sensitive = SENSITIVE_TAGS.has(tag) || /type\s*=\s*["']?password/i.test(selector + ' ' + domPath);
        const styles: Record<string, string> = {};
        for (const [name, value] of Object.entries(entry.styles ?? {})) {
            const key = name.toLowerCase();
            if (STYLE_WHITELIST_SET.has(key)) {
                const text = cleanText(value, 120);
                if (text) styles[key] = text;
            }
        }
        const route = cleanText(entry.route, 2048);
        const source = parseSource(entry.source);
        out.push({
            selector, domPath, tag, text: sensitive ? '' : cleanText(entry.text, PICKED_TEXT_MAX_LENGTH),
            styles, rect: sanitizeRect(entry.rect),
            ...(route ? { route } : {}),
            ...(source ? { source } : {})
        });
    }
    return out;
}

// 文件可能属于预览或任务的不同检出版本，只认本次使用的根。缺失、悬空或越界均剥离定位。
export async function resolvePickedSources(elements: PickedElement[], root?: string): Promise<PickedElement[]> {
    if (!elements.some(el => el.source)) return elements;
    const realRoot = root && await fs.realpath(root).catch(() => undefined);
    return Promise.all(elements.map(async element => {
        if (!element.source) return element;
        if (realRoot) {
            const file = await fs.realpath(path.resolve(realRoot, element.source.file)).catch(() => undefined);
            if (file) {
                const rel = path.relative(realRoot, file);
                if (rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) return element;
            }
        }
        const { source, ...rest } = element;
        return rest;
    }));
}
