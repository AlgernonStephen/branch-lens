import { getCpuPool } from '../workers/cpuPool.js';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import type ts from 'typescript';
import { loadOptionalTypeScript } from '../core/optionalTs.js';
import { getBranchChangedFiles, git, repoHash, resolveRefToSha } from './tree.js';
import { summarizeFileChanges } from './fileClassifier.js';
import { buildImportGraph, inferSampleParams, isImportSource, readRepoSources, traceAffectedEntries, vueBlocks, type RepoSources } from './importGraph.js';
import type { CompareTarget, DiscoveredPageRoute, RepoOverrideConfig } from '../types.js';

type Page = Pick<DiscoveredPageRoute, 'route' | 'sourceFile' | 'framework' | 'noLogin' | 'componentName'> &
    { declarationFile?: string; hashRouter?: boolean };
type ResolveImport = Awaited<ReturnType<typeof buildImportGraph>>['resolveImport'];

const ROUTE_LABEL_HINTS: Array<[RegExp, string]> = [
    [/room[-_]?workspace|room[-_]?detail|\/room/i, '房间效果图工作台'],
    [/project[-_]?progress/i, '项目进度视图'],
    [/client[-_]?progress[-_]?timeline/i, '客户进度时间线'],
    [/client[-_]?progress/i, '客户进度页'],
    [/client[-_]?project/i, '客户项目详情'],
    [/client[-_]?intent/i, '客户意向方案'],
    [/client[-_]?dashboard/i, '客户首页'],
    [/supplier/i, '供应商管理'],
    [/today/i, '今日工作台'],
    [/miniapp/i, '小程序端预览'],
    [/admin\/users/i, '后台用户管理'],
    [/admin\/projects/i, '后台项目管理'],
    [/admin\/audit/i, '后台审计日志'],
    [/admin/i, '管理后台'],
    [/material/i, '材料库'],
    [/task/i, '任务管理'],
    [/setting/i, '系统设置'],
    [/chat/i, '项目沟通'],
    [/buckle/i, '箱包扣件目录'],
    [/zipper/i, '拉链展厅'],
    [/wardrobe/i, '衣柜展厅'],
    [/en\.html/i, '英文版展厅'],
    [/dashboard/i, '总览工作台'],
    [/login/i, '登录页'],
];

function inferRouteLabel(route: string, componentName: string): string {
    const hay = `${route} ${componentName}`;
    for (const [re, label] of ROUTE_LABEL_HINTS) {
        if (re.test(hay)) return label;
    }
    if (route === '/' || route === '/index.html') return '默认首页';
    return componentName || route;
}

function tokenize(str: string): string[] {
    return str
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .map(t => (t.length > 4 && t.endsWith('s') ? t.slice(0, -1) : t))
        .filter(t => t.length >= 3 && !['src', 'page', 'component', 'index', 'tsx', 'jsx', 'vue', 'css', 'scss', 'test', 'mjs', 'spec', 'dist', 'app', 'web', 'admin', 'design', 'review', 'html', 'asset'].includes(t));
}

const guard = /^(ProtectedRoute|AdminProtected|RequireAuth|PrivateRoute|AuthGuard)$/;
const routerCall = /^(createBrowserRouter|createHashRouter|createMemoryRouter|useRoutes|createRouter)$/;
const sourceRoot = /^(?:src\/|(?:web|client|frontend)\/src\/|(?:apps|packages)\/[^/]+\/src\/|(?:app|pages|routers?)\/|(?:App\.|routes?\b|router))/i;
const convention = /^(?:(web|client|frontend|(?:apps|packages)\/[^/]+)\/)?(?:src\/)?(app|pages|routes)\/(.+)\.(tsx?|jsx?|mjs|vue)$/;
const appRoot = (file: string) => /^(web|client|frontend|(?:apps|packages)\/[^/]+)\//.exec(file)?.[1] ?? '';

function joinRoute(base: string, child: string) {
    return (child.startsWith('/') ? child : path.posix.join(base, child)) || '/';
}

function parseRoutes(ts: typeof import('typescript'), file: string, source: string, resolve: ResolveImport): Page[] {
    if (!/(?:<\s*(?:[\w$]+\.)*(?:Route|HashRouter)\b|\b(?:createBrowserRouter|createHashRouter|createMemoryRouter|createRouter|useRoutes|pathname)\b|\bvue-router\b|['"]?\bpath\b['"]?\s*(?:\/\*[\s\S]*?\*\/\s*)*:|\b\w*routes\s*[:=]|\bexport\s+default\s*\[)/i.test(source)) return [];
    function unwrap(node: ts.Expression): ts.Expression {
        while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node)) {
            node = node.expression;
        }
        return node;
    }

    function findNode<T extends ts.Node>(node: ts.Node, predicate: (n: ts.Node) => n is T): T | undefined {
        return predicate(node) ? node : ts.forEachChild(node, child => findNode(child, predicate));
    }

    const isTag = (node: ts.Node) => ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node);
    const tagName = (tag: ts.JsxOpeningLikeElement) => tag.tagName.getText().split('.').pop()!;

    function attribute(tag: ts.JsxOpeningLikeElement, name: string) {
        const attr = tag.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText() === name) as ts.JsxAttribute | undefined;
        const init = attr?.initializer;
        return init && ts.isJsxExpression(init) ? init.expression : init ?? attr;
    }

    function property(object: ts.ObjectLiteralExpression, key: string) {
        const prop = object.properties.find(p => p.name && (ts.isStringLiteral(p.name) ? p.name.text : p.name.getText()) === key);
        if (prop && ts.isPropertyAssignment(prop)) return prop.initializer;
        if (prop && ts.isShorthandPropertyAssignment(prop)) return prop.name;
    }

    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.TSX);
    const modules = new Map<string, string>();
    const bindings = new Map<string, ts.Expression>();
    const calls: ts.CallExpression[] = [];
    const arrays: ts.Expression[] = [];
    let vueRouter = false;

    function collect(node: ts.Node) {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
            const spec = node.moduleSpecifier.text;
            if (spec === 'vue-router') vueRouter = true;
            const clause = node.importClause;
            if (clause?.name) modules.set(clause.name.text, spec);
            const named = clause?.namedBindings;
            if (named && ts.isNamedImports(named)) for (const item of named.elements) modules.set(item.name.text, spec);
            if (named && ts.isNamespaceImport(named)) modules.set(named.name.text, spec);
        }
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
            bindings.set(node.name.text, node.initializer);
            if (/routes$/i.test(node.name.text)) arrays.push(node.initializer);
        }
        if (ts.isExportAssignment(node)) arrays.push(node.expression);
        if (ts.isCallExpression(node) && routerCall.test(node.expression.getText())) calls.push(node);
        ts.forEachChild(node, collect);
    }
    collect(ast);

    function component(node?: ts.Node) {
        if (!node) return { sourceFile: file };
        const tag = findNode(node, (n): n is ts.JsxOpeningLikeElement => isTag(n) && /^[A-Z]/.test(tagName(n))
            && !guard.test(tagName(n)) && !/^(Suspense|Fragment|Route|Routes)$/.test(tagName(n)));
        const ident = tag?.tagName ?? (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) ? node : undefined);
        const name = ident?.getText();
        const binding = name && bindings.get(name);
        const dynamic = findNode(binding || node, (n): n is ts.CallExpression =>
            ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword);
        const arg = dynamic?.arguments[0];
        const spec = name && modules.get(name.split('.')[0]) || (arg && ts.isStringLiteralLike(arg) ? arg.text : undefined);
        const sourceFile = (spec && resolve(file, spec)) || file;
        return { componentName: name || (spec && path.posix.parse(spec).name), sourceFile };
    }
    const hasGuard = (node?: ts.Node) => !!node && !!findNode(node, (n): n is ts.JsxOpeningLikeElement | ts.Identifier =>
        isTag(n) && guard.test(tagName(n)) || ts.isIdentifier(n) && guard.test(n.text));

    const pages = new Map<string, Page>();
    const indexRoutes = new Set<string>();
    function add(route: string, node: ts.Node | undefined, protectedRoute: boolean, framework: Page['framework'], index = false, hashRouter = false) {
        if (indexRoutes.has(route)) return;
        const entry = component(node);
        if (route.endsWith('/*') && (!node || entry.componentName === 'Navigate' || entry.componentName === 'Redirect')) return;
        if (index) indexRoutes.add(route);
        pages.set(route, { route, framework, noLogin: !protectedRoute, declarationFile: file, hashRouter, ...entry });
    }

    function visit(node: ts.Node, base: string, protectedRoute: boolean, hashRouter: boolean) {
        const tag = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;
        if (tag) {
            hashRouter ||= tagName(tag) === 'HashRouter';
            if (guard.test(tagName(tag))) protectedRoute = true;
            if (tagName(tag) === 'Route') {
                const route = attribute(tag, 'path');
                const element = attribute(tag, 'element') ?? attribute(tag, 'Component');
                protectedRoute ||= hasGuard(element);
                const index = !!attribute(tag, 'index');
                if (route && ts.isStringLiteralLike(route)) base = joinRoute(base, route.text);
                if ((route && ts.isStringLiteralLike(route)) || index) add(base, element, protectedRoute, 'react-router', index, hashRouter);
            }
        }
        if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken].includes(node.operatorToken.kind)) {
            const [literal, other] = ts.isStringLiteralLike(node.right) ? [node.right, node.left] : [node.left, node.right];
            if (ts.isStringLiteralLike(literal) && literal.text.startsWith('/') && /\bpathname\b/.test(other.getText())) {
                let parent: ts.Node = node;
                while (parent.parent && ts.isExpression(parent.parent) && !ts.isConditionalExpression(parent.parent)) {
                    if (ts.isBinaryExpression(parent.parent) && parent.parent.left === parent && parent.parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) break;
                    parent = parent.parent;
                }
                const branch = parent.parent;
                const rendered = ts.isIfStatement(branch) ? branch.thenStatement : ts.isConditionalExpression(branch) ? branch.whenTrue
                    : ts.isBinaryExpression(branch) ? branch.right : undefined;
                if (!pages.has(literal.text)) add(literal.text, rendered, protectedRoute, 'custom');
            }
        }
        ts.forEachChild(node, child => visit(child, base, protectedRoute, hashRouter));
    }
    visit(ast, '/', false, false);

    const visitedArrays = new Set<ts.Expression>();
    function parseArray(expr: ts.Expression | undefined, base: string, protectedRoute: boolean, vue: boolean, hashRouter = false, ancestors = new Set<ts.Expression>()) {
        if (!expr) return;
        const value = unwrap(expr);
        if (ancestors.has(value)) return;
        const next = new Set(ancestors).add(value);
        if (ts.isIdentifier(value)) return parseArray(bindings.get(value.text), base, protectedRoute, vue, hashRouter, next);
        if (!ts.isArrayLiteralExpression(value)) return;
        visitedArrays.add(value);
        for (const item of value.elements) {
            if (ts.isSpreadElement(item)) {
                parseArray(item.expression, base, protectedRoute, vue, hashRouter, next);
                continue;
            }
            if (!ts.isObjectLiteralExpression(item)) continue;
            const child = property(item, 'path');
            const index = property(item, 'index')?.kind === ts.SyntaxKind.TrueKeyword;
            const route = child && ts.isStringLiteralLike(child) ? joinRoute(base, child.text) : base;
            const vueComponent = property(item, 'component');
            const element = vueComponent ?? property(item, 'Component') ?? property(item, 'element') ?? property(item, 'lazy');
            const meta = property(item, 'meta');
            const locked = protectedRoute || hasGuard(element) || !!(meta && ts.isObjectLiteralExpression(meta)
                && property(meta, 'requiresAuth')?.kind === ts.SyntaxKind.TrueKeyword);
            if ((child && ts.isStringLiteralLike(child)) || index) add(route, element, locked, vue || vueComponent ? 'vue-router' : 'react-router', index, hashRouter);
            parseArray(property(item, 'children'), route, locked, vue || !!vueComponent, hashRouter, next);
        }
    }
    for (const call of calls) {
        const arg = call.arguments[0];
        if (!arg) continue;
        if (call.expression.getText() === 'createRouter' && ts.isObjectLiteralExpression(arg)) {
            const history = property(arg, 'history');
            parseArray(property(arg, 'routes'), '/', false, true, !!history && /\bcreateWebHashHistory\b/.test(history.getText()));
        } else parseArray(arg, '/', false, vueRouter, call.expression.getText() === 'createHashRouter');
    }
    for (const expr of arrays) {
        const value = unwrap(expr);
        const bound = ts.isIdentifier(value) ? bindings.get(value.text) ?? value : value;
        if (!visitedArrays.has(unwrap(bound))) parseArray(bound, '/', false, vueRouter);
    }
    return [...pages.values()];
}

function discoverFilePages(sources: RepoSources, explicit: Page[], reverse: Map<string, Set<string>>, compiler: typeof ts | null): Page[] {
    const routes: Page[] = [];
    const explicitRoots = new Set(explicit.map(page => appRoot(page.declarationFile ?? page.sourceFile)));
    const explicitFiles = new Set(explicit.map(page => page.sourceFile));
    const nextRoots = new Set<string>();
    const nuxtRoots = new Set<string>();
    for (const [file, text] of sources.text) {
        if (/(?:^|\/)next\.config\.|(?:^|\/)app\/(?:.*\/)?page\.[jt]sx?$/.test(file)) nextRoots.add(appRoot(file));
        if (/(?:^|\/)nuxt\.config\./.test(file)) nuxtRoots.add(appRoot(file));
        if (compiler && path.posix.basename(file) === 'package.json') {
            const pkg = compiler.parseConfigFileTextToJson(file, text).config;
            const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
            if (deps.next) nextRoots.add(appRoot(file));
            if (deps.nuxt || deps['vite-plugin-pages'] || deps['unplugin-vue-router']) nuxtRoots.add(appRoot(file));
        }
    }
    for (const file of sources.text.keys()) {
        const match = convention.exec(file);
        if (!match || !isImportSource(file)) continue;
        const [, root = '', kind, name, ext] = match;
        if (compiler && kind === 'routes') continue;
        const parts = name.split('/');
        const leaf = parts.pop()!;
        if (kind === 'app') {
            if (leaf !== 'page' || ext === 'vue' || parts.some(s => s.startsWith('_') || s.startsWith('@'))) continue;
            const appDir = file.slice(0, -name.length - ext.length - 1);
            // App Router 隐式加载从根到当前目录的 layout。
            for (let i = 0; i <= parts.length; i++) {
                const stem = path.posix.join(appDir, ...parts.slice(0, i), 'layout');
                for (const ext of ['tsx', 'jsx', 'ts', 'js', 'mjs']) {
                    const layout = stem + '.' + ext;
                    if (!sources.files.has(layout)) continue;
                    if (!reverse.has(layout)) reverse.set(layout, new Set());
                    reverse.get(layout)!.add(file);
                }
            }
        } else {
            if (parts[0] === 'api' || ['_app', '_document', '_error'].includes(leaf)) continue;
            if (ext === 'vue' && explicitFiles.has(file) && !nuxtRoots.has(root)) continue;
            if (ext !== 'vue' && explicitRoots.has(root) && !nextRoots.has(root)) continue;
            if (leaf !== 'index') parts.push(leaf);
        }
        const segments = parts.filter(p => !/^\(.*\)$/.test(p)).map(p => ext === 'vue' ? p.replace(/^_(\w+)$/, ':$1') : p);
        routes.push({ route: '/' + segments.join('/'), componentName: segments.at(-1) || '首页', sourceFile: file,
            noLogin: true, framework: kind === 'routes' ? 'custom' : ext === 'vue' ? 'nuxt' : 'nextjs' });
    }
    return routes;
}

const staticSkip = /(?:^|\/)(?:\.[^/]+|node_modules|assets|outputs?|docs|qa|exports|design-previews|deployments|tmp|tests?|dist|build|coverage)(?:\/|$)/;

function staticDirectory(devCommand?: string) {
    const match = devCommand?.match(/--directory\s+(?:"([^"]+)"|'([^']+)'|(\S+))/);
    return match ? match.slice(1).find(Boolean) ?? '' : undefined;
}

async function discoverStaticHtmlRoutes(repo: string, directory: string | undefined, files: Set<string>) {
    const serveRoot = path.resolve(repo, directory || '.');
    const prefix = path.relative(repo, serveRoot).split(path.sep).join('/');
    const rooted = prefix ? prefix + '/' : '';
    let htmlFiles = [...files].filter(f => f.startsWith(rooted) && /\.html$/i.test(f)).map(f => f.slice(rooted.length));
    const liveDirectory = directory !== undefined && htmlFiles.length === 0;
    if (liveDirectory) {
        htmlFiles = [];
        async function walk(dir: string) {
            for (const entry of await fs.readdir(path.join(serveRoot, dir), { withFileTypes: true })) {
                const rel = path.posix.join(dir, entry.name);
                if (staticSkip.test(rel)) continue;
                if (entry.isDirectory()) await walk(rel);
                else if (entry.isFile() && /\.html$/i.test(rel)) htmlFiles.push(rel);
            }
        }
        try { await walk(''); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    const pages = htmlFiles.filter(f => !staticSkip.test(f)).map((rel): Page => ({
        route: '/' + rel.replace(/(^|\/)index\.html$/, '$1'), sourceFile: rooted + rel,
        componentName: path.posix.basename(rel), framework: 'static-html', noLogin: true
    }));
    return { pages, liveDirectory };
}

async function compareFiles(repo: string, base: string, target: string) {
    const files = await getBranchChangedFiles(repo, base, target);
    if (files.length || base === '__working__' || target === '__working__') return files;
    const parents = await git(repo, 'log', '-1', '--format=%P', target, '--');
    const firstParent = parents.split(' ')[0];
    return firstParent ? getBranchChangedFiles(repo, firstParent, target) : files;
}

// 匹配 React/Vue :id、Next/Nuxt [id]、[...slug] 和 [[...slug]]。
const parameters = /:([\w-]+)(?:\([^)]*\))?[?*+]?|\[\[?(?:\.\.\.)?([\w-]+)\]\]?|(\*)(?=\/|$)/g;
const namesOf = (route: string) => [...new Set([...route.matchAll(parameters)].map(m => m[1] ?? m[2] ?? m[3]))];
const repeatedParam = (segment: string) => segment.includes('...') || /[*+]$/.test(segment);

function expandRoute(route: string, configured: Record<string, string>, inferred: Record<string, string>) {
    const paramNames = namesOf(route);
    if (!paramNames.length) return { resolvedRoute: route, isParameterized: false };
    const override = Object.hasOwn(configured, route) ? configured[route] : '';
    const fullPath = /^\/(?!\/)/.test(override) && !/[\\\x00-\x1f\x7f]/.test(override);
    const values = Object.fromEntries(paramNames.map(name => [name,
        (!fullPath && paramNames.length === 1 && override) || (Object.hasOwn(configured, name) && configured[name]) || inferred[name] || '1']));
    if (fullPath) {
        const segments = override.split(/[?#]/, 1)[0].split('/');
        route.split('/').forEach((segment, i) => {
            const [name] = namesOf(segment);
            if (name && segments[i]) values[name] = repeatedParam(segment) ? segments.slice(i).join('/') : segments[i];
        });
    }
    const resolvedRoute = fullPath ? override : route.replace(parameters, (param, colon, bracket, splat) => {
        const value = values[colon ?? bracket ?? splat];
        return repeatedParam(param) ? value.split('/').map(encodeURIComponent).join('/') : encodeURIComponent(value);
    });
    return { resolvedRoute, isParameterized: true, paramNames, sampleParams: values };
}

interface StaticRouteAnalysis {
    pages: Page[];
    graph: Pick<Awaited<ReturnType<typeof buildImportGraph>>, 'reverse'>;
    allInferredParams: Record<string, string>;
}

const staticRouteCache = new Map<string, StaticRouteAnalysis>();

async function analyzeRoutes(repo: string, targetRef: string, directory: string | undefined, compiler?: typeof ts | null): Promise<StaticRouteAnalysis> {
    const targetKey = await resolveRefToSha(repo, targetRef).catch(() => null);
    const staticDirKey = directory === undefined ? '' : path.resolve(repo, directory);
    const compilerMode = compiler === undefined ? 'auto' : compiler === null ? 'no-ts' : 'ts';
    const key = targetKey ? `${repoHash(repo)}\0${targetKey}\0${compilerMode}\0${staticDirKey}` : null;
    if (key) {
        const hit = staticRouteCache.get(key);
        if (hit) {
            staticRouteCache.delete(key);
            staticRouteCache.set(key, hit);
            return hit;
        }
    }
    const ref = targetRef === '__working__' ? targetRef : targetKey ?? targetRef;
    const { pages, reverseEntries, allInferredParams, liveDirectory } = compiler
        ? await analyzeStaticRoutes(repo, ref, directory, compiler)
        : await getCpuPool().run({ kind: 'analyzeRoutes', repo, ref, directory, useTypeScript: compiler === undefined },
            () => analyzeStaticRoutes(repo, ref, directory, compiler));
    const result = { pages, graph: { reverse: new Map(reverseEntries.map(([file, importers]) => [file, new Set(importers)])) }, allInferredParams };
    // --directory 可回退到 Git 管辖范围外的实时文件，提交标识无法覆盖这些变化。
    if (key && !liveDirectory) {
        staticRouteCache.set(key, result);
        if (staticRouteCache.size > 16) staticRouteCache.delete(staticRouteCache.keys().next().value!);
    }
    return result;
}

export async function analyzeStaticRoutes(repo: string, ref: string, directory?: string, compiler = loadOptionalTypeScript(repo)) {
    const sources = await readRepoSources(repo, ref);
    const graph = await buildImportGraph(repo, sources, compiler);
    const explicit: Page[] = [];
    if (compiler) {
        for (const [file, text] of sources.text) {
            if (!sourceRoot.test(file) || !isImportSource(file) || /\.(css|scss|less)$/.test(file)) continue;
            const code = file.endsWith('.vue') ? vueBlocks(text).filter(m => m[1] === 'script').map(m => m[3]).join('\n') : text;
            explicit.push(...parseRoutes(compiler, file, code, graph.resolveImport));
        }
    }
    const filePages = discoverFilePages(sources, explicit, graph.reverse, compiler);
    const { pages: staticPages, liveDirectory } = await discoverStaticHtmlRoutes(repo, directory, sources.files);
    const pages = new Map<string, Page>();
    for (const page of [...explicit, ...filePages, ...staticPages]) {
        const key = appRoot(page.declarationFile ?? page.sourceFile) + '\0' + page.route;
        if (!pages.has(key)) pages.set(key, page);
    }
    const uniquePages = [...pages.values()];
    const allInferredParams = await inferSampleParams(repo, uniquePages.flatMap(page => namesOf(page.route)), sources);
    const reverseEntries = [...graph.reverse].map(([file, importers]): [string, string[]] => [file, [...importers]]);
    return { pages: uniquePages, reverseEntries, allInferredParams, liveDirectory };
}

export async function discoverCompareTargets(repo: string, baseRef: string, targetRef: string, devCommandOrConfig?: string | RepoOverrideConfig, compiler?: typeof ts | null) {
    const config = typeof devCommandOrConfig === 'string' ? { devCommand: devCommandOrConfig } : devCommandOrConfig ?? {};
    const [{ pages, graph, allInferredParams }, files] = await Promise.all([
        analyzeRoutes(repo, targetRef, staticDirectory(config.devCommand), compiler), compareFiles(repo, baseRef, targetRef)
    ]);
    const changeSummary = summarizeFileChanges(files);
    // 静态多页站的独立 JS 与数据文件也可用于推荐页面。
    const changes = files.filter(f => f.category !== 'test' && f.category !== 'backend'
        && (isImportSource(f.path) || /\.(json|html|css|m?js|svg)$/i.test(f.path))).map(f => f.path);
    const configured = config.routeParams ?? {};
    const impacts = traceAffectedEntries(graph, changes);
    const branchTokens = new Set(tokenize(targetRef));
    const fileTokens = changes.map(file => ({ file, tokens: new Set(tokenize(file)) }));
    const allRoutes: DiscoveredPageRoute[] = pages.map(({ declarationFile, hashRouter, ...page }) => {
        const { route, sourceFile, componentName = '' } = page;
        const tokens = tokenize(`${route} ${componentName} ${page.framework === 'static-html' ? '' : sourceFile}`);
        const unique = [...new Set(tokens)];
        // 内联路由共用声明文件。其余路由导入的页面不能算作该内联页面的依赖。
        const impact = sourceFile === declarationFile && !changes.includes(sourceFile) ? undefined : impacts.get(sourceFile);
        const dir = path.posix.dirname(sourceFile) + '/';
        const neighbors = page.framework === 'static-html' && route !== '/' && route.endsWith('/') ? changes.filter(f => f.startsWith(dir)) : [];
        const hints = fileTokens.filter(f => unique.some(t => f.tokens.has(t)));
        const changedFiles = impact || neighbors.length ? [...new Set([...(impact?.changedFiles ?? []), ...neighbors])] : hints.map(f => f.file);
        const overlap = hints.reduce((max, f) => Math.max(max, unique.filter(t => f.tokens.has(t)).length), 0);
        let score = Math.min(36, overlap * 12) + Math.min(24, unique.filter(t => branchTokens.has(t)).length * 8);
        if (impact) score += impact.depth === 0 ? 1000 : 840 - impact.depth * 60;
        if (neighbors.length) score += Math.min(60, neighbors.length * 6);
        const expanded = expandRoute(route, configured, allInferredParams);
        if (hashRouter && !expanded.resolvedRoute.startsWith('/#')) expanded.resolvedRoute = '/#' + expanded.resolvedRoute;
        if (score && page.noLogin && !expanded.isParameterized) score += /\/design-review\//.test(route) ? 30 : 6;
        const reason = impact ? (impact.depth ? `经 ${impact.depth} 层依赖关联改动` : '页面源文件直接改动')
            : neighbors.length ? '页面目录内有改动' : hints.length ? '文件名与页面匹配'
            : score ? '分支名称与页面匹配' : route === '/' ? '应用入口路由' : '全仓页面';
        return { ...page, ...expanded, label: inferRouteLabel(route, componentName), affected: !!impact || !!neighbors.length,
            changedFiles, dependencyDepth: impact?.depth, score, reason };
    });
    allRoutes.sort((a, b) => b.score - a.score || Number(a.isParameterized) - Number(b.isParameterized) || a.route.localeCompare(b.route));

    const best = allRoutes[0];
    let recommended = best?.score && changes.length ? best : undefined;
    if (recommended?.isParameterized && !recommended.noLogin && !configured[recommended.route]) {
        // 受保护的参数页若有匹配同一批改动的免登录设计预览，优先直达预览。
        const sameChanges = new Set(recommended.changedFiles);
        const pageTokens = new Set(tokenize(recommended.route + ' ' + recommended.componentName));
        recommended = allRoutes.find(p => p.noLogin && !p.isParameterized && p.route.startsWith('/design-review/')
            && tokenize(p.route).some(t => pageTokens.has(t)) && p.changedFiles.some(f => sameChanges.has(f))) ?? recommended;
    }
    const recommendedRoute = recommended?.resolvedRoute ?? '/';
    const targets: CompareTarget[] = allRoutes.filter(p => p.score || p.isParameterized || p.route === '/').map(p => ({
        route: p.resolvedRoute, routeTemplate: p.route, label: p.label, reason: p.reason!, noLogin: p.noLogin,
        isParameterized: p.isParameterized, dependencyDepth: p.dependencyDepth, changedFiles: p.changedFiles, score: p.score
    }));
    if (!targets.some(t => t.route === '/')) targets.push({ route: '/', label: '默认首页', noLogin: true,
        changedFiles: [], score: 0, reason: !changes.length ? '两版本暂无前端文件差异' : '返回应用默认入口' });
    return { recommendedRoute, targets, allRoutes, changeSummary };
}
