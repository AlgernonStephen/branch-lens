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

const EXPR_PREFIX_KEYWORDS = new Set([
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
    'new',
    'delete',
    'export'
]);

const REGEX_ALLOWED_PUNCT = new Set([
    '(', '[', '{', ',', ';', ':', '?', '=', '!', '&', '|', '^', '~', '+', '-', '*', '/', '%', '<', '>'
]);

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

function isFragmentTag(tagName: string): boolean {
    return tagName === 'Fragment' || tagName.endsWith('.Fragment');
}

/**
 * 兼容 `\r\n`、单独 `\r` 与 `\n` 三种换行符，精确计算每行起始偏移。
 */
function computeLineStarts(code: string): number[] {
    const starts = [0];
    for (let i = 0; i < code.length; i++) {
        const ch = code[i];
        if (ch === '\r') {
            if (code[i + 1] === '\n') {
                i++;
            }
            starts.push(i + 1);
        }
        else if (ch === '\n') {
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

/**
 * 跳过 JS/TS 正则字面量 `/pattern/flags`：
 * - 正确处理反斜杠转义与字符类 `[...]`（字符类内的未转义 `/` 不结束正则）；
 * - 若在闭合 `/` 之前遇到未转义换行符，说明并非合法正则字面量，返回 -1 回退按除法处理。
 */
function skipRegexLiteral(code: string, start: number): number {
    const n = code.length;
    let i = start + 1;
    let inCharClass = false;
    while (i < n) {
        const ch = code[i];
        if (ch === '\n' || ch === '\r') {
            return -1;
        }
        if (ch === '\\') {
            if (i + 1 >= n || code[i + 1] === '\n' || code[i + 1] === '\r') {
                return -1;
            }
            i += 2;
            continue;
        }
        if (ch === '[') {
            inCharClass = true;
            i++;
            continue;
        }
        if (ch === ']') {
            inCharClass = false;
            i++;
            continue;
        }
        if (ch === '/' && !inCharClass) {
            i++;
            while (i < n && isIdentStart(code[i])) {
                i++;
            }
            return i;
        }
        i++;
    }
    return -1;
}

function skipLineComment(code: string, start: number): number {
    let i = start + 2;
    while (i < code.length && code[i] !== '\n' && code[i] !== '\r') {
        i++;
    }
    return i;
}

function skipBlockComment(code: string, start: number): number {
    const end = code.indexOf('*/', start + 2);
    return end === -1 ? code.length : end + 2;
}

/**
 * 跳过 JSX 组件泛型参数 `<Select<Item>>` 中的平衡尖括号（含字符串与注释）。
 */
function skipBalancedAngle(code: string, start: number): number {
    const n = code.length;
    let depth = 0;
    let i = start;
    while (i < n) {
        const ch = code[i];
        if (ch === '\'' || ch === '"') {
            i = skipString(code, i, ch);
            continue;
        }
        if (ch === '/' && code[i + 1] === '/') {
            i = skipLineComment(code, i);
            continue;
        }
        if (ch === '/' && code[i + 1] === '*') {
            i = skipBlockComment(code, i);
            continue;
        }
        if (ch === '<') {
            depth++;
        }
        else if (ch === '>') {
            depth--;
            if (depth === 0) {
                return i + 1;
            }
        }
        i++;
    }
    return n;
}

/**
 * 纯函数实现：统一双模式（JS/TS 代码模式 ↔ JSX 子节点模式）单遍递归下降扫描 TSX/JSX 源码，
 * 为每个合法 JSX 开始标签注入 `data-bl-source="<relPath>:<line>:<col>"`：
 * - 正确区分正则字面量（含字符类 `[...]` 内未转义 `/`）与除法运算符；
 * - 在 `{...}` 属性表达式与 `${...}` 模板插值内统一调用同一扫描器，完整支持多层嵌套 JSX 与 JSX 文本中的单引号/斜杠；
 * - 兼容 `\r\n`、`\r`、`\n` 行号且保持原文件换行不变。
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

    const n = code.length;
    const lineStarts = computeLineStarts(code);
    const insertions: Array<{ offset: number; text: string }> = [];

    const parseOpeningTag = (ltIndex: number): {
        tagName: string;
        insertOffset: number;
        endOffset: number;
        selfClosing: boolean;
        hasAttribute: boolean;
    } | null => {
        const savedInsertionsLen = insertions.length;
        const fail = () => {
            insertions.length = savedInsertionsLen;
            return null;
        };

        let i = ltIndex + 1;
        if (i >= n || !isIdentStart(code[i])) {
            return fail();
        }

        const nameStart = i;
        while (i < n && isTagNamePart(code[i])) {
            i++;
        }
        const tagName = code.slice(nameStart, i);
        if (!tagName) {
            return fail();
        }

        let insertOffset = i;
        if (i < n && code[i] === '<') {
            const afterGenerics = skipBalancedAngle(code, i);
            if (afterGenerics >= n) {
                return fail();
            }
            i = afterGenerics;
            insertOffset = i;
        }

        if (i < n && !isWhitespace(code[i]) && code[i] !== '>' && code[i] !== '/') {
            return fail();
        }

        let hasAttribute = false;
        let attrCount = 0;

        while (i < n) {
            while (i < n && isWhitespace(code[i])) {
                i++;
            }
            if (i >= n) {
                return fail();
            }

            const ch = code[i];
            if (ch === '>') {
                // 排除函数类型或无属性泛型 `<T>(x: T) => ...`
                if (attrCount === 0) {
                    let k = i + 1;
                    while (k < n && isWhitespace(code[k])) k++;
                    if (k < n && code[k] === '(') {
                        const closingMarker = `</${tagName}`;
                        if (!code.includes(closingMarker, i + 1)) {
                            return fail();
                        }
                    }
                }
                return {
                    tagName,
                    insertOffset,
                    endOffset: i + 1,
                    selfClosing: false,
                    hasAttribute
                };
            }
            if (ch === '/' && code[i + 1] === '>') {
                return {
                    tagName,
                    insertOffset,
                    endOffset: i + 2,
                    selfClosing: true,
                    hasAttribute
                };
            }
            if (ch === '{') {
                let inner = i + 1;
                while (inner < n && isWhitespace(code[inner])) inner++;
                if (code.slice(inner, inner + 3) !== '...') {
                    return fail();
                }
                const afterBrace = scanCode(i + 1, true);
                if (afterBrace === -1) {
                    return fail();
                }
                i = afterBrace;
                attrCount++;
                continue;
            }
            if (!isIdentStart(ch)) {
                return fail();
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
                    return fail();
                }
            }
            if (parsedAttr === attribute) {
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
                if (i >= n) return fail();
                const valCh = code[i];
                if (valCh === '"' || valCh === '\'') {
                    i = skipString(code, i, valCh);
                }
                else if (valCh === '{') {
                    // 递归调用完整 scanCode，确保属性表达式中的嵌套 JSX（如 extra={<Badge />}）也被扫描注入
                    const afterBrace = scanCode(i + 1, true);
                    if (afterBrace === -1) {
                        return fail();
                    }
                    i = afterBrace;
                }
                else {
                    // JSX 属性值只允许字符串字面量或 `{expr}`，否则大概率是泛型默认值 `<T = string>`
                    return fail();
                }
            }
        }

        return fail();
    };

    const recordTag = (ltIndex: number, parsed: { tagName: string; insertOffset: number; hasAttribute: boolean }) => {
        if (!parsed.hasAttribute && !isFragmentTag(parsed.tagName)) {
            const { line, col } = offsetToLineCol(lineStarts, ltIndex);
            const escaped = `${cleanRel}:${line}:${col}`.replace(/"/g, '&quot;');
            insertions.push({
                offset: parsed.insertOffset,
                text: ` ${attribute}="${escaped}"`
            });
        }
    };

    const scanJsxChildren = (start: number, expectedTag: string): number => {
        let i = start;
        while (i < n) {
            const ch = code[i];
            if (ch === '{') {
                const afterBrace = scanCode(i + 1, true);
                if (afterBrace === -1) return n;
                i = afterBrace;
                continue;
            }
            if (ch === '<') {
                if (code[i + 1] === '/') {
                    let k = i + 2;
                    while (k < n && isWhitespace(code[k])) k++;
                    const closeNameStart = k;
                    while (k < n && isTagNamePart(code[k])) k++;
                    const closeName = code.slice(closeNameStart, k);
                    while (k < n && isWhitespace(code[k])) k++;
                    if (k < n && code[k] === '>') {
                        const afterClose = k + 1;
                        if (closeName === expectedTag) {
                            return afterClose;
                        }
                        i = afterClose;
                        continue;
                    }
                }
                if (code[i + 1] === '>') {
                    i = scanJsxChildren(i + 2, '');
                    continue;
                }
                const parsed = parseOpeningTag(i);
                if (parsed) {
                    recordTag(i, parsed);
                    if (parsed.selfClosing) {
                        i = parsed.endOffset;
                    }
                    else {
                        i = scanJsxChildren(parsed.endOffset, parsed.tagName);
                    }
                    continue;
                }
            }
            i++;
        }
        return n;
    };

    const scanTemplate = (start: number): number => {
        let i = start + 1;
        while (i < n) {
            const ch = code[i];
            if (ch === '\\') {
                i += 2;
                continue;
            }
            if (ch === '`') {
                return i + 1;
            }
            if (ch === '$' && code[i + 1] === '{') {
                const afterBrace = scanCode(i + 2, true);
                if (afterBrace === -1) return n;
                i = afterBrace;
                continue;
            }
            i++;
        }
        return n;
    };

    /**
     * 扫描 JS/TS 代码段；若 `stopOnBrace` 为 true，则在遇到匹配的顶层 `}` 时返回 `}` 之后的索引，未闭合返回 -1。
     */
    const scanCode = (start: number, stopOnBrace: boolean): number => {
        let i = start;
        let braceDepth = stopOnBrace ? 1 : 0;
        let canRegex = true;
        let canJsx = true;

        while (i < n) {
            const ch = code[i];
            if (isWhitespace(ch)) {
                i++;
                continue;
            }
            if (ch === '\'' || ch === '"') {
                i = skipString(code, i, ch);
                canRegex = false;
                canJsx = false;
                continue;
            }
            if (ch === '`') {
                i = scanTemplate(i);
                canRegex = false;
                canJsx = false;
                continue;
            }
            if (ch === '/' && code[i + 1] === '/') {
                i = skipLineComment(code, i);
                continue;
            }
            if (ch === '/' && code[i + 1] === '*') {
                i = skipBlockComment(code, i);
                continue;
            }
            if (ch === '/' && canRegex) {
                const reEnd = skipRegexLiteral(code, i);
                if (reEnd !== -1) {
                    i = reEnd;
                    canRegex = false;
                    canJsx = false;
                    continue;
                }
            }
            if (ch === '{') {
                if (stopOnBrace) braceDepth++;
                canRegex = true;
                canJsx = true;
                i++;
                continue;
            }
            if (ch === '}') {
                if (stopOnBrace) {
                    braceDepth--;
                    if (braceDepth === 0) {
                        return i + 1;
                    }
                }
                canRegex = true;
                canJsx = true;
                i++;
                continue;
            }
            if (ch === '<' && canJsx) {
                if (code[i + 1] === '>') {
                    i = scanJsxChildren(i + 2, '');
                    canRegex = false;
                    canJsx = false;
                    continue;
                }
                const parsed = parseOpeningTag(i);
                if (parsed) {
                    recordTag(i, parsed);
                    if (parsed.selfClosing) {
                        i = parsed.endOffset;
                    }
                    else {
                        i = scanJsxChildren(parsed.endOffset, parsed.tagName);
                    }
                    canRegex = false;
                    canJsx = false;
                    continue;
                }
            }
            if (isIdentStart(ch)) {
                const s = i;
                i++;
                while (i < n && isIdentPart(code[i])) i++;
                const word = code.slice(s, i);
                const allowsExpr = EXPR_PREFIX_KEYWORDS.has(word);
                canRegex = allowsExpr;
                canJsx = allowsExpr;
                continue;
            }
            if (ch >= '0' && ch <= '9') {
                i++;
                while (i < n && (isIdentPart(code[i]) || code[i] === '.')) i++;
                canRegex = false;
                canJsx = false;
                continue;
            }
            if (ch === ')' || ch === ']') {
                canRegex = false;
                canJsx = false;
                i++;
                continue;
            }
            if ((ch === '+' && code[i + 1] === '+') || (ch === '-' && code[i + 1] === '-')) {
                canRegex = false;
                canJsx = false;
                i += 2;
                continue;
            }
            if (ch === '=' && code[i + 1] === '>') {
                canRegex = true;
                canJsx = true;
                i += 2;
                continue;
            }
            const allowsExpr = REGEX_ALLOWED_PUNCT.has(ch);
            canRegex = allowsExpr;
            canJsx = allowsExpr;
            i++;
        }
        return stopOnBrace ? -1 : n;
    };

    scanCode(0, false);

    if (insertions.length === 0) {
        return null;
    }

    insertions.sort((a, b) => a.offset - b.offset);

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
