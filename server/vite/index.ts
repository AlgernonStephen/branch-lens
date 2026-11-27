import path from 'node:path';

export interface BranchLensVitePluginOptions {
    /** 自定义仓库根目录，默认使用 Vite 的 `config.root` */
    root?: string;
    /** 注入到 JSX 元素的源码定位属性名，默认 `data-bl-source` */
    attribute?: string;
    /** 额外跳过处理的文件路径正则列表 */
    exclude?: RegExp[];
}

export interface BranchLensVitePlugin {
    name: string;
    apply: 'serve';
    enforce: 'pre';
    configResolved?: (config: { root?: string }) => void;
    transform?: (code: string, id: string) => { code: string; map: null } | null;
}

const DEFAULT_ATTR = 'data-bl-source';
const JSX_EXT_PATTERN = /\.[jt]sx$/;
const EXPR_START_KEYWORDS = new Set([
    'return',
    'yield',
    'await',
    'case',
    'default',
    'else',
    'do',
    'throw',
    'typeof',
    'void',
    'in',
    'of',
    'instanceof',
    'export'
]);
const NON_JSX_PRECEDING_CHARS = new Set([')', ']']);

function isIdentStart(ch: string): boolean {
    const c = ch.charCodeAt(0);
    return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentPart(ch: string): boolean {
    const c = ch.charCodeAt(0);
    return isIdentStart(ch) || (c >= 48 && c <= 57);
}

function isTagNamePart(ch: string): boolean {
    return isIdentPart(ch) || ch === '-' || ch === '.' || ch === ':';
}

function isWhitespace(ch: string): boolean {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function skipString(code: string, start: number, quote: string): number {
    let i = start + 1;
    while (i < code.length) {
        const ch = code[i];
        if (ch === '\\') {
            i += 2;
            continue;
        }
        if (ch === quote) {
            return i + 1;
        }
        i++;
    }
    return code.length;
}

function skipTemplateLiteral(code: string, start: number): number {
    let i = start + 1;
    while (i < code.length) {
        const ch = code[i];
        if (ch === '\\') {
            i += 2;
            continue;
        }
        if (ch === '`') {
            return i + 1;
        }
        if (ch === '$' && code[i + 1] === '{') {
            i = skipBalanced(code, i + 1, '{', '}');
            continue;
        }
        i++;
    }
    return code.length;
}

function skipBalanced(code: string, start: number, openCh: string, closeCh: string): number {
    let depth = 0;
    let i = start;
    while (i < code.length) {
        const ch = code[i];
        if (ch === '\'' || ch === '"') {
            i = skipString(code, i, ch);
            continue;
        }
        if (ch === '`') {
            i = skipTemplateLiteral(code, i);
            continue;
        }
        if (ch === '/' && code[i + 1] === '/') {
            const nl = code.indexOf('\n', i + 2);
            i = nl === -1 ? code.length : nl + 1;
            continue;
        }
        if (ch === '/' && code[i + 1] === '*') {
            const end = code.indexOf('*/', i + 2);
            i = end === -1 ? code.length : end + 2;
            continue;
        }
        if (ch === openCh) {
            depth++;
        }
        else if (ch === closeCh) {
            depth--;
            if (depth === 0) {
                return i + 1;
            }
        }
        i++;
    }
    return code.length;
}

function computeLineStarts(code: string): number[] {
    const starts = [0];
    for (let i = 0; i < code.length; i++) {
        if (code[i] === '\n') {
            starts.push(i + 1);
        }
    }
    return starts;
}

function offsetToLineCol(lineStarts: number[], offset: number): { line: number; col: number } {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (lineStarts[mid] <= offset) {
            lo = mid + 1;
        }
        else {
            hi = mid - 1;
        }
    }
    const idx = Math.max(0, lo - 1);
    return {
        line: idx + 1,
        col: offset - lineStarts[idx] + 1
    };
}

function canPrecedeJsx(code: string, ltIndex: number): boolean {
    let i = ltIndex - 1;
    while (i >= 0 && isWhitespace(code[i])) {
        i--;
    }
    if (i < 0)
        return true;

    const prev = code[i];
    if (NON_JSX_PRECEDING_CHARS.has(prev))
        return false;
    // 数字或字符串字面量后紧跟 `<` 是比较运算符
    if ((prev >= '0' && prev <= '9') || prev === '\'' || prev === '"' || prev === '`') {
        return false;
    }
    if (isIdentPart(prev)) {
        let start = i;
        while (start > 0 && isIdentPart(code[start - 1])) {
            start--;
        }
        const word = code.slice(start, i + 1);
        return EXPR_START_KEYWORDS.has(word);
    }
    return true;
}

function isFragmentTag(tagName: string): boolean {
    return tagName === 'Fragment' || tagName.endsWith('.Fragment');
}

interface ParsedOpeningTag {
    insertOffset: number;
    endOffset: number;
    hasAttribute: boolean;
}

/**
 * 尝试从 `<` 位置解析一个合法的 JSX 开始标签（支持属性、表达式、`{...spread}`、组件泛型参数）。
 * 若语法不符合 JSX 开始标签（例如 TypeScript 泛型 `<T extends Foo>` 或比较表达式 `a < b`），返回 null。
 */
function parseJsxOpeningTag(code: string, ltIndex: number, attrName: string): ParsedOpeningTag | null {
    const n = code.length;
    let i = ltIndex + 1;
    if (i >= n || !isIdentStart(code[i])) {
        return null;
    }

    const nameStart = i;
    while (i < n && isTagNamePart(code[i])) {
        i++;
    }
    const tagName = code.slice(nameStart, i);
    if (!tagName || isFragmentTag(tagName)) {
        return null;
    }

    // 紧跟标签名后可以是空白、`/`、`>` 或 TSX 组件泛型 `<Select<Item> ...>`
    let insertOffset = i;
    if (i < n && code[i] === '<') {
        const afterGenerics = skipBalanced(code, i, '<', '>');
        if (afterGenerics >= n)
            return null;
        i = afterGenerics;
        insertOffset = i;
    }

    if (i < n && !isWhitespace(code[i]) && code[i] !== '>' && code[i] !== '/') {
        return null;
    }

    let hasAttribute = false;
    let attrCount = 0;

    while (i < n) {
        while (i < n && isWhitespace(code[i])) {
            i++;
        }
        if (i >= n)
            return null;

        const ch = code[i];
        if (ch === '>') {
            // 排除函数类型或无属性泛型 `<T>(x: T) => ...`
            if (attrCount === 0) {
                let k = i + 1;
                while (k < n && isWhitespace(code[k])) k++;
                if (k < n && code[k] === '(') {
                    const closingMarker = `</${tagName}`;
                    if (!code.includes(closingMarker, i + 1)) {
                        return null;
                    }
                }
            }
            return { insertOffset, endOffset: i + 1, hasAttribute };
        }
        if (ch === '/' && code[i + 1] === '>') {
            return { insertOffset, endOffset: i + 2, hasAttribute };
        }
        if (ch === '{') {
            // 仅允许 JSX 展开属性 `{...props}`
            let inner = i + 1;
            while (inner < n && isWhitespace(code[inner])) inner++;
            if (code.slice(inner, inner + 3) !== '...') {
                return null;
            }
            i = skipBalanced(code, i, '{', '}');
            attrCount++;
            continue;
        }
        if (!isIdentStart(ch)) {
            // 遇到 `,`、`;`、`(`、`)`、`&`、`|` 等非属性字符说明不是 JSX 开始标签
            return null;
        }

        const attrStart = i;
        while (i < n && (isIdentPart(code[i]) || code[i] === '-' || code[i] === ':')) {
            i++;
        }
        const parsedAttr = code.slice(attrStart, i);
        // 排除 `<T extends Foo>` 泛型参数语法
        if (parsedAttr === 'extends' || parsedAttr === 'in' || parsedAttr === 'out') {
            let look = i;
            while (look < n && isWhitespace(code[look])) look++;
            if (look < n && code[look] !== '=' && code[look] !== '>' && code[look] !== '/') {
                return null;
            }
        }
        if (parsedAttr === attrName) {
            hasAttribute = true;
        }
        attrCount++;

        while (i < n && isWhitespace(code[i])) {
            i++;
        }
        if (i < n && code[i] === '=') {
            i++;
            while (i < n && isWhitespace(code[i])) {
                i++;
            }
            if (i >= n)
                return null;
            const valCh = code[i];
            if (valCh === '"' || valCh === '\'') {
                i = skipString(code, i, valCh);
            }
            else if (valCh === '{') {
                i = skipBalanced(code, i, '{', '}');
            }
            else {
                // JSX 属性值只允许字符串字面量或 `{expr}`，否则大概率是泛型默认值 `<T = string>`
                return null;
            }
        }
    }

    return null;
}

/**
 * 纯函数实现：为 TSX/JSX 源码中的每个 JSX 开始标签注入 `data-bl-source="<relPath>:<line>:<col>"`。
 * 保持原始换行不变，因此不改变后续任何代码行号。
 */
export function transformJsxSource(
    code: string,
    relFilePath: string,
    attribute = DEFAULT_ATTR
): { code: string; injectedCount: number } | null {
    const cleanRel = relFilePath.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!cleanRel || cleanRel.startsWith('/') || cleanRel.startsWith('..')) {
        return null;
    }

    const lineStarts = computeLineStarts(code);
    const insertions: Array<{ offset: number; text: string }> = [];
    const n = code.length;
    let i = 0;

    while (i < n) {
        const ch = code[i];
        if (ch === '\'' || ch === '"') {
            i = skipString(code, i, ch);
            continue;
        }
        if (ch === '`') {
            i = skipTemplateLiteral(code, i);
            continue;
        }
        if (ch === '/' && code[i + 1] === '/') {
            const nl = code.indexOf('\n', i + 2);
            i = nl === -1 ? n : nl + 1;
            continue;
        }
        if (ch === '/' && code[i + 1] === '*') {
            const end = code.indexOf('*/', i + 2);
            i = end === -1 ? n : end + 2;
            continue;
        }
        if (ch === '<' && canPrecedeJsx(code, i)) {
            const parsed = parseJsxOpeningTag(code, i, attribute);
            if (parsed) {
                if (!parsed.hasAttribute) {
                    const { line, col } = offsetToLineCol(lineStarts, i);
                    const escaped = `${cleanRel}:${line}:${col}`.replace(/"/g, '&quot;');
                    insertions.push({
                        offset: parsed.insertOffset,
                        text: ` ${attribute}="${escaped}"`
                    });
                }
                i = parsed.endOffset;
                continue;
            }
        }
        i++;
    }

    if (insertions.length === 0) {
        return null;
    }

    let out = '';
    let cursor = 0;
    for (const ins of insertions) {
        out += code.slice(cursor, ins.offset) + ins.text;
        cursor = ins.offset;
    }
    out += code.slice(cursor);
    return { code: out, injectedCount: insertions.length };
}

/**
 * 可选的 Vite 开发插件（`branch-lens/vite`）：
 * 仅在 `serve`（开发服务器）模式下运行，为项目内 `.jsx`/`.tsx` 的 JSX 元素自动注入
 * `data-bl-source="<相对路径>:<行>:<列>"`，供 BranchLens 点选元素时精确反查源码位置。
 *
 * 须由用户在自己的 `vite.config.ts` 中手动启用，BranchLens 绝不会自动修改用户项目配置。
 */
export function branchLensSourcePlugin(options: BranchLensVitePluginOptions = {}): BranchLensVitePlugin {
    const attribute = options.attribute && /^[a-z][a-z0-9-]*$/i.test(options.attribute)
        ? options.attribute
        : DEFAULT_ATTR;
    const excludeList = options.exclude ?? [];
    let resolvedRoot = options.root ? path.resolve(options.root) : process.cwd();

    return {
        name: 'branch-lens:source',
        apply: 'serve',
        enforce: 'pre',
        configResolved(config) {
            if (!options.root && config?.root) {
                resolvedRoot = path.resolve(config.root);
            }
        },
        transform(code, id) {
            if (!id || id.startsWith('\0')) {
                return null;
            }
            const cleanId = id.split(/[?#]/, 1)[0];
            if (!JSX_EXT_PATTERN.test(cleanId)) {
                return null;
            }
            if (cleanId.includes('/node_modules/') || cleanId.includes('\\node_modules\\')) {
                return null;
            }
            if (excludeList.some(re => re.test(cleanId))) {
                return null;
            }

            const rel = path.relative(resolvedRoot, path.resolve(cleanId));
            if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
                return null;
            }

            const relPosix = rel.split(path.sep).join('/');
            const transformed = transformJsxSource(code, relPosix, attribute);
            if (!transformed) {
                return null;
            }
            return {
                code: transformed.code,
                map: null
            };
        }
    };
}

export default branchLensSourcePlugin;
