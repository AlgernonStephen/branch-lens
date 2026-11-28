import type { BoundingBox, PickedElement } from '../../../types';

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
  'z-index',
] as const;

const STYLE_WHITELIST_SET = new Set<string>(PICKED_ELEMENT_STYLE_WHITELIST);
const SENSITIVE_TAGS = new Set<string>(['input', 'textarea', 'select', 'option', 'optgroup']);
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/g;
const URI_OR_DRIVE_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
export const PICKED_TEXT_MAX_LENGTH = 80;

function stripControlChars(input: string): string {
  return input.replace(CONTROL_CHAR_PATTERN, ' ').replace(/\s+/g, ' ').trim();
}

function truncateCodePoints(input: string, maxLen: number): string {
  const chars = Array.from(input);
  return chars.length <= maxLen ? input : chars.slice(0, maxLen).join('');
}

/**
 * 前端展示前的源码路径安全校验：
 * 仅允许仓库内相对路径，拒绝绝对路径、盘符、URI 协议、`..` 路径穿越段与控制字符。
 */
export function sanitizeClientSourcePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (!raw || raw.length > 512) return null;
  if (CONTROL_CHAR_PATTERN.test(raw)) return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return null;
  if (URI_OR_DRIVE_PATTERN.test(trimmed)) return null;

  const unified = trimmed.replace(/\\/g, '/');
  const rawSegments = unified.split('/');
  const cleanSegments: string[] = [];
  for (const seg of rawSegments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return null;
    cleanSegments.push(seg);
  }
  if (cleanSegments.length === 0) return null;
  return cleanSegments.join('/');
}

export function sanitizeClientPickedElement(raw: unknown): PickedElement | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const selector =
    typeof obj.selector === 'string' ? stripControlChars(obj.selector).slice(0, 240) : '';
  if (!selector) return null;

  const rawTag = typeof obj.tag === 'string' ? stripControlChars(obj.tag).toLowerCase() : '';
  const tag = /^[a-z][a-z0-9-]*$/.test(rawTag) ? rawTag.slice(0, 40) : 'element';

  const domPath =
    typeof obj.domPath === 'string' && stripControlChars(obj.domPath)
      ? stripControlChars(obj.domPath).slice(0, 400)
      : selector;

  const isSensitive =
    SENSITIVE_TAGS.has(tag) ||
    /type\s*=\s*["']?password["']?/i.test(selector) ||
    /type\s*=\s*["']?password["']?/i.test(domPath);
  const rawText = !isSensitive && typeof obj.text === 'string' ? stripControlChars(obj.text) : '';
  const text = truncateCodePoints(rawText, PICKED_TEXT_MAX_LENGTH);

  const rawRect =
    obj.rect && typeof obj.rect === 'object' ? (obj.rect as Record<string, unknown>) : {};
  const toInt = (v: unknown, min: number, max: number) => {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? Math.round(Math.max(min, Math.min(max, n))) : 0;
  };
  const rect: BoundingBox = {
    x: toInt(rawRect.x, -100_000, 100_000),
    y: toInt(rawRect.y, -100_000, 100_000),
    width: toInt(rawRect.width, 0, 100_000),
    height: toInt(rawRect.height, 0, 100_000),
  };

  const styles: Record<string, string> = {};
  if (obj.styles && typeof obj.styles === 'object' && !Array.isArray(obj.styles)) {
    for (const [k, v] of Object.entries(obj.styles as Record<string, unknown>)) {
      const key = k.toLowerCase();
      if (!STYLE_WHITELIST_SET.has(key) || typeof v !== 'string') continue;
      const val = stripControlChars(v).slice(0, 120);
      if (val) styles[key] = val;
    }
  }

  let source: PickedElement['source'] | undefined;
  if (obj.source && typeof obj.source === 'object' && !Array.isArray(obj.source)) {
    const src = obj.source as Record<string, unknown>;
    const file = sanitizeClientSourcePath(src.file);
    const line =
      typeof src.line === 'number' ? Math.floor(src.line) : Number.parseInt(String(src.line ?? ''), 10);
    if (file && Number.isFinite(line) && line >= 1 && line <= 1_000_000) {
      const next: NonNullable<PickedElement['source']> = { file, line };
      if (src.column !== undefined && src.column !== null && src.column !== '') {
        const col =
          typeof src.column === 'number'
            ? Math.floor(src.column)
            : Number.parseInt(String(src.column), 10);
        if (Number.isFinite(col) && col >= 1 && col <= 100_000) {
          next.column = col;
        }
      }
      if (typeof src.component === 'string') {
        const comp = stripControlChars(src.component).replace(/[`\r\n]/g, '').slice(0, 80);
        if (comp) next.component = comp;
      }
      source = next;
    }
  }

  return {
    selector,
    domPath,
    tag,
    text,
    rect,
    styles,
    ...(source ? { source } : {}),
  };
}

export function formatPickedSourceLocation(source: NonNullable<PickedElement['source']>): string {
  return source.column ? `${source.file}:${source.line}:${source.column}` : `${source.file}:${source.line}`;
}
