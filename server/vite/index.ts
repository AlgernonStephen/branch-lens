import path from 'node:path';
import type ts from 'typescript';
import { requireTypeScript } from '../core/optionalTs.js';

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

function isFragmentTag(tagName: string): boolean {
    return tagName === 'Fragment' || tagName.endsWith('.Fragment');
}

/**
 * 纯函数实现：直接使用 TypeScript 官方编译器 AST（`ts.createSourceFile`）解析 TSX/JSX，
 * 仅对真实的 `JsxOpeningElement` 与 `JsxSelfClosingElement` 注入 `data-bl-source="<relPath>:<line>:<col>"`：
 * - 天然免疫正则字面量（如 `if (ok) /<button>/.test(text)`）、比较/位运算（如 `a<<b>c`）与各类注释/字符串边界；
 * - 递归遍历完整 AST，覆盖 `<button{...props}>`、属性间块注释、组件泛型 `<Select<Array<Item>>>` 及属性表达式内嵌套 JSX；
 * - 通过 `sf.getLineAndCharacterOfPosition` 精确计算 1-based 行列（原生兼容 `\n`、`\r\n` 与单独 `\r`），且不改变原始换行。
 */
export function transformJsxSource(
    code: string,
    relFilePath: string,
    attribute = DEFAULT_ATTR,
    isTsx = true
): { code: string; injectedCount: number } | null {
    return transform(code, relFilePath, attribute, isTsx);
}

function transform(
    code: string,
    relFilePath: string,
    attribute: string,
    isTsx: boolean,
    root?: string
): { code: string; injectedCount: number } | null {
    const cleanRel = relFilePath.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!cleanRel || cleanRel.startsWith('/') || cleanRel.startsWith('..')) {
        return null;
    }

    const ts = requireTypeScript('branch-lens/vite', root);
    const scriptKind = isTsx ? ts.ScriptKind.TSX : ts.ScriptKind.JSX;
    const sf = ts.createSourceFile(cleanRel, code, ts.ScriptTarget.Latest, true, scriptKind);
    const insertions: Array<{ offset: number; text: string }> = [];

    const visit = (node: ts.Node) => {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
            const tagText = node.tagName.getText(sf);
            if (!isFragmentTag(tagText)) {
                const alreadyHasAttr = node.attributes.properties.some(
                    prop => ts.isJsxAttribute(prop) && prop.name.getText(sf) === attribute
                );
                if (!alreadyHasAttr) {
                    const insertOffset = node.attributes.pos;
                    const startPos = node.getStart(sf);
                    const { line, character } = sf.getLineAndCharacterOfPosition(startPos);
                    const escaped = `${cleanRel}:${line + 1}:${character + 1}`.replace(/"/g, '&quot;');
                    const nextCh = code[insertOffset];
                    const trailingSpace = nextCh === '{' ? ' ' : '';
                    insertions.push({
                        offset: insertOffset,
                        text: ` ${attribute}="${escaped}"${trailingSpace}`
                    });
                }
            }
        }
        ts.forEachChild(node, visit);
    };

    ts.forEachChild(sf, visit);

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
            const transformed = transform(code, relPosix, attribute, cleanId.endsWith('.tsx'), resolvedRoot);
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
