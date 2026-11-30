import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type ts from 'typescript';
import { loadOptionalTypeScript } from '../core/optionalTs.js';
import { git, resolveRefToSha } from './tree.js';

const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.vue', '.css', '.scss', '.less'];
const ignoredDir = /(?:^|\/)(?:\.[^/]+|node_modules|dist|build|out|output|outputs|coverage|target|vendor|test-results)(?:\/|$)/;
const testFile = /(?:^|\/)(?:__tests__|tests?|e2e)\/|\.(?:test|spec|d)\.[^/]+$/;
const styleFile = /\.(?:css|scss|less)$/i;
const sampleFile = /(?:^|[/.\-_])(?:__)?(?:mocks?|fixtures?|seeds?|samples?)(?:__|data)?(?:[/.\-_]|$)/i;

export function isImportSource(file: string) {
    return extensions.includes(path.posix.extname(file)) && !testFile.test(file) && !ignoredDir.test(file);
}

function needsText(file: string) {
    return !ignoredDir.test(file) && (isImportSource(file) || /^(ts|js)config\.json$/.test(file)
        || /^(?:(?:web|client|frontend|(?:apps|packages)\/[^/]+)\/)?package\.json$/.test(file)
        || (sampleFile.test(file) && /\.(json|[cm]?js|ts)$/.test(file) && !/\.(test|spec)\./.test(file)));
}

async function workingFiles(repo: string, dir = ''): Promise<string[]> {
    const result: string[] = [];
    for (const entry of await fs.readdir(path.join(repo, dir), { withFileTypes: true })) {
        const file = path.posix.join(dir, entry.name);
        if (entry.isDirectory() && !ignoredDir.test(file)) result.push(...await workingFiles(repo, file));
        else if (entry.isFile()) result.push(file);
    }
    return result;
}

export interface RepoSources {
    files: Set<string>;
    text: Map<string, string>;
}

// 按对象 ID 批量读取目标分支的源码，不切换工作树。cat-file 的长度单位是字节。
async function readBlobs(repo: string, blobs: [string, string][], texts: Map<string, string>) {
    const buffer = await new Promise<Buffer>((resolve, reject) => {
        const child = execFile('git', ['-C', repo, 'cat-file', '--batch'], { encoding: 'buffer', maxBuffer: 128 * 1024 * 1024 },
            (error, stdout) => error ? reject(error) : resolve(stdout));
        child.stdin!.end(blobs.map(([, oid]) => oid + '\n').join(''));
    });
    let offset = 0;
    for (const [file] of blobs) {
        const newline = buffer.indexOf(10, offset);
        const size = Number(buffer.toString('ascii', offset, newline).split(' ')[2]);
        const end = newline + 1 + size;
        texts.set(file, buffer.toString('utf8', newline + 1, end));
        offset = end + 1;
    }
}

export async function readRepoSources(repo: string, ref = '__working__'): Promise<RepoSources> {
    const text = new Map<string, string>();
    if (ref === '__working__') {
        const files = new Set(await workingFiles(repo));
        const wanted = [...files].filter(needsText);
        for (let i = 0; i < wanted.length; i += 64) {
            await Promise.all(wanted.slice(i, i + 64).map(async file => {
                text.set(file, await fs.readFile(path.join(repo, file), 'utf8'));
            }));
        }
        return { files, text };
    }
    const sha = await resolveRefToSha(repo, ref);
    const tree = await git(repo, 'ls-tree', '-rz', sha);
    const files = new Set<string>();
    const blobs: [string, string][] = [];
    for (const record of tree.split('\0')) {
        if (!record.startsWith('100')) continue; // 只读取普通文件，排除符号链接和子模块。
        const tab = record.indexOf('\t');
        const file = record.slice(tab + 1);
        files.add(file);
        if (needsText(file)) blobs.push([file, record.slice(0, tab).split(' ')[2]]);
    }
    for (let i = 0; i < blobs.length; i += 128) await readBlobs(repo, blobs.slice(i, i + 128), text);
    return { files, text };
}

function importResolver(repo: string, sources: RepoSources, compiler: typeof ts | null) {
    const config = ['tsconfig.json', 'jsconfig.json'].find(file => sources.text.has(file));
    const parsed = config && compiler?.parseConfigFileTextToJson(config, sources.text.get(config)!);
    if (parsed && parsed.error) throw new Error(`无法解析 ${config} 中的编译器配置`);
    const options = (parsed && parsed.config?.compilerOptions || {}) as Pick<ts.CompilerOptions, 'baseUrl' | 'paths'>;
    const base = path.relative(repo, path.resolve(repo, options.baseUrl ?? '.')).split(path.sep).join('/');
    const aliases = Object.entries(options.paths ?? {}).sort(([a], [b]) => b.split('*')[0].length - a.split('*')[0].length);

    function resolveFile(candidate: string) {
        const bare = candidate.replace(/\.m?jsx?$/, '');
        const partial = path.posix.join(path.posix.dirname(candidate), '_' + path.posix.basename(candidate));
        return [candidate, ...extensions.map(ext => bare + ext), ...extensions.map(ext => path.posix.join(candidate, 'index' + ext)),
            partial, partial + '.scss'].find(file => sources.text.has(file));
    }

    return (importer: string, specifier: string, style = false): string | undefined => {
        const name = specifier.split(/[?#]/, 1)[0];
        if (name.startsWith('.')) return resolveFile(path.posix.join(path.posix.dirname(importer), name));
        if (name.startsWith('/')) return resolveFile(name.slice(1));
        if (style) {
            const relative = resolveFile(path.posix.join(path.posix.dirname(importer), name));
            if (relative) return relative;
        }
        for (const [alias, targets] of aliases) {
            const [prefix, suffix] = alias.split('*');
            const exact = suffix === undefined;
            if (exact ? name !== alias : !name.startsWith(prefix) || !name.endsWith(suffix)) continue;
            const part = exact ? '' : name.slice(prefix.length, name.length - suffix.length);
            for (const target of targets) {
                const resolved = resolveFile(path.posix.join(base, target.replace('*', part)));
                if (resolved) return resolved;
            }
        }
        if (options.baseUrl !== undefined) return resolveFile(path.posix.join(base, name));
    };
}

function styleImports(source: string) {
    const refs = [];
    for (const [, clause] of source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/@(?:import|use)\s+([^;{}]+)/gi)) {
        // Sass 支持以逗号分隔的导入，Less 支持 (reference)，CSS 的 url() 允许无引号路径。
        const paths = /(?:^|,)\s*(?:\([^)]*\)\s*)?(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^"'\s(),]+)(?=\s*\)))/gi;
        for (const [, double, single, bare] of clause.matchAll(paths)) refs.push({ name: double ?? single ?? bare, style: true });
    }
    return refs;
}

function moduleImports(source: string, compiler: typeof ts | null) {
    if (compiler) return compiler.preProcessFile(source, true, true).importedFiles.map(file => ({ name: file.fileName, style: false }));
    // 先识别模块声明，再跳过注释和字符串，避免把其中的字面内容当作依赖。
    const refs = [];
    const declarations = /(?<![\w$.])(?:import\s*(?:\(\s*|(?=["']))|(?:import|export)\b\s*(?:type\s+)?(?:(?:[\w$]+\s*,\s*)?(?:\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?)\s*|[\w$]+\s+)from\s*)(["'])([^"'\r\n]+)\1|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|(["'\x60])(?:\\[\s\S]|(?!\3)[^\\])*\3/g;
    for (const [, , name] of source.matchAll(declarations)) {
        if (name) refs.push({ name, style: false });
    }
    return refs;
}

export function vueBlocks(source: string) {
    return [...source.matchAll(/<(script|style)\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/\1\s*>)/gi)];
}

function imports(file: string, source: string, compiler: typeof ts | null) {
    if (styleFile.test(file)) return styleImports(source);
    if (!file.endsWith('.vue')) return moduleImports(source, compiler);
    return vueBlocks(source).flatMap(([, tag, attrs, body = '']) => {
        const src = /\bsrc\s*=\s*["']([^"']+)["']/.exec(attrs)?.[1];
        return src ? [{ name: src, style: tag === 'style' }] : tag === 'script' ? moduleImports(body, compiler) : styleImports(body);
    });
}

export async function buildImportGraph(repo: string, sources?: RepoSources, compiler = loadOptionalTypeScript(repo)) {
    const tree = sources ?? await readRepoSources(repo);
    const resolveImport = importResolver(repo, tree, compiler);
    const reverse = new Map<string, Set<string>>();
    for (const [file, source] of tree.text) {
        if (!isImportSource(file)) continue;
        for (const { name, style } of imports(file, source, compiler)) {
            const dep = resolveImport(file, name, style);
            if (!dep) continue;
            if (!reverse.has(dep)) reverse.set(dep, new Set());
            reverse.get(dep)!.add(file);
        }
    }
    return { reverse, resolveImport };
}

export interface EntryImpact {
    depth: number;
    changedFiles: string[];
}

export function traceAffectedEntries(graph: Pick<Awaited<ReturnType<typeof buildImportGraph>>, 'reverse'>, changedFiles: Iterable<string>, maxDepth = 8) {
    const impacts = new Map<string, EntryImpact>();
    for (const changed of new Set(changedFiles)) {
        const queue = [{ file: changed, depth: 0 }];
        const seen = new Set([changed]);
        for (let i = 0; i < queue.length; i++) {
            const { file, depth } = queue[i];
            const impact = impacts.get(file) ?? { depth, changedFiles: [] };
            impact.depth = Math.min(impact.depth, depth);
            impact.changedFiles.push(changed);
            impacts.set(file, impact);
            if (depth === maxDepth) continue;
            for (const upstream of graph.reverse.get(file) ?? []) {
                if (seen.has(upstream)) continue;
                seen.add(upstream);
                queue.push({ file: upstream, depth: depth + 1 });
            }
        }
    }
    return impacts;
}

export async function inferSampleParams(repo: string, paramNames: Iterable<string>, sources?: RepoSources): Promise<Record<string, string>> {
    const missing = new Set(paramNames);
    const params = Object.fromEntries([...missing].map(name => [name, '1']));
    if (!missing.size) return params;
    const files = sources ? [...sources.text.keys()] : (await workingFiles(repo)).filter(needsText);
    for (const file of files.filter(file => sampleFile.test(file)).sort()) {
        const source = sources ? sources.text.get(file)! : await fs.readFile(path.join(repo, file), 'utf8');
        const fields = source.matchAll(/(?:["']([\w-]+)["']|\b(\w+))\s*:\s*(?:["']([^"'\r\n]+)["']|(\d+)\b)/g);
        for (const [, quoted, bare, literal, number] of fields) {
            const name = quoted ?? bare;
            if (missing.delete(name)) params[name] = literal ?? number;
        }
        if (!missing.size) break;
    }
    return params;
}
