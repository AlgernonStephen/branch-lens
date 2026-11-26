import path from 'node:path';
import { promises as fs } from 'node:fs';
import { getBranchDiff, git } from './tree.js';
import type { ChangedFileStat, CompareTarget } from '../types.js';

interface DiscoveredRoute {
    route: string;
    componentName: string;
    sourceFile: string;
    noLogin: boolean;
    label: string;
    isParameterized: boolean;
}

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

async function readTextSafe(filePath: string): Promise<string | null> {
    try {
        return await fs.readFile(filePath, 'utf8');
    }
    catch {
        return null;
    }
}

async function fileExists(p: string): Promise<boolean> {
    try {
        await fs.access(p);
        return true;
    }
    catch {
        return false;
    }
}

function parseReactRouterApp(content: string, baseDir: string): DiscoveredRoute[] {
    const routes: DiscoveredRoute[] = [];
    // Map component identifier -> imported file path
    const importMap = new Map<string, string>();
    // lazy(() => import("./pages/RoomDetail")...)
    const lazyRe = /const\s+(\w+)\s*=\s*(?:[^;\n]*?)lazy\s*\([\s\S]{0,260}?import\(\s*["']([^"']+)["']\s*\)/g;
    for (const m of content.matchAll(lazyRe)) {
        importMap.set(m[1], m[2]);
    }
    // static import Foo from "./pages/Foo" or import { Foo, Bar } from "./pages/..."
    const staticRe = /import\s+(?:(\w+)|\{([^}]+)\})\s+from\s+["']([^"']+)["']/g;
    for (const m of content.matchAll(staticRe)) {
        const mod = m[3];
        if (m[1]) importMap.set(m[1], mod);
        if (m[2]) {
            for (const item of m[2].split(',')) {
                const parts = item.trim().split(/\s+as\s+/);
                const local = (parts[1] || parts[0] || '').trim();
                if (local) importMap.set(local, mod);
            }
        }
    }

    // Determine protected block ranges (lines inside <ProtectedRoute or <AdminProtected)
    const lines = content.split('\n');
    let protectedDepth = 0;
    const seen = new Set<string>();

    for (const line of lines) {
        if (/<(?:ProtectedRoute|AdminProtected)\b/.test(line) && !/<\/(?:ProtectedRoute|AdminProtected)>/.test(line)) {
            protectedDepth++;
        }
        // Match <Route path="/foo" element={<Comp ... />} />
        const routeMatch = line.match(/<Route\s+[^>]*path\s*=\s*["']([^"']+)["'][^>]*element\s*=\s*\{\s*<(\w+)/);
        if (routeMatch) {
            const routePath = routeMatch[1];
            const comp = routeMatch[2];
            if (routePath !== '*' && !routePath.includes('*') && !seen.has(routePath)) {
                seen.add(routePath);
                const rawImport = importMap.get(comp) || '';
                const sourceFile = rawImport
                    ? path.normalize(path.join(baseDir, rawImport)).replace(/\\/g, '/')
                    : '';
                const isDesignReview = /\/(?:design-review|preview|demo|share)\b/i.test(routePath);
                const isProtected = protectedDepth > 0 && !isDesignReview;
                routes.push({
                    route: routePath,
                    componentName: comp,
                    sourceFile,
                    noLogin: isDesignReview || (!isProtected && routePath !== '/admin/login'),
                    label: inferRouteLabel(routePath, comp),
                    isParameterized: routePath.includes(':')
                });
            }
        }
        // Match direct pathname === "/design-review/..." checks
        const pathnameMatch = line.match(/pathname[^"']*===\s*["'](\/[^"']+)["']/);
        if (pathnameMatch) {
            const routePath = pathnameMatch[1];
            const nextCompMatch = line.match(/<(\w+DesignReview|\w+Page|\w+Review|\w+)\s*\/>/);
            if (!seen.has(routePath)) {
                seen.add(routePath);
                const comp = nextCompMatch?.[1] || '';
                const isDesignReview = /\/(?:design-review|preview|demo|share)\b/i.test(routePath);
                routes.push({
                    route: routePath,
                    componentName: comp,
                    sourceFile: comp && importMap.get(comp) ? path.normalize(path.join(baseDir, importMap.get(comp)!)).replace(/\\/g, '/') : '',
                    noLogin: isDesignReview || true,
                    label: inferRouteLabel(routePath, comp),
                    isParameterized: routePath.includes(':')
                });
            }
        }
        if (/<\/Route>/.test(line) && protectedDepth > 0 && /^\s*<\/Route>\s*$/.test(line)) {
            protectedDepth = Math.max(0, protectedDepth - 1);
        }
    }

    // Second pass: catch multi-line pathname === "/design-review/..." followed by <Comp /> on next line
    const multiPathnameRe = /pathname[^"']*===\s*["'](\/[^"']+)["'][\s\S]{0,220}?<(\w+)\s*\/>/g;
    for (const m of content.matchAll(multiPathnameRe)) {
        const routePath = m[1];
        const comp = m[2];
        const existing = routes.find(r => r.route === routePath);
        const rawImport = importMap.get(comp) || '';
        const sourceFile = rawImport ? path.normalize(path.join(baseDir, rawImport)).replace(/\\/g, '/') : '';
        if (existing) {
            if (!existing.componentName) existing.componentName = comp;
            if (!existing.sourceFile && sourceFile) existing.sourceFile = sourceFile;
            existing.label = inferRouteLabel(routePath, comp);
        }
        else {
            routes.push({
                route: routePath,
                componentName: comp,
                sourceFile,
                noLogin: true,
                label: inferRouteLabel(routePath, comp),
                isParameterized: routePath.includes(':')
            });
        }
    }

    return routes;
}

async function discoverNextAppRoutes(repo: string): Promise<DiscoveredRoute[]> {
    const out: DiscoveredRoute[] = [];
    for (const base of ['app', 'src/app']) {
        const root = path.join(repo, base);
        if (!(await fileExists(root))) continue;
        const walk = async (dir: string, segs: string[]) => {
            let entries;
            try {
                entries = await fs.readdir(dir, { withFileTypes: true });
            }
            catch {
                return;
            }
            for (const entry of entries) {
                if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'api') continue;
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    const nextSegs = entry.name.startsWith('(') ? segs : [...segs, entry.name];
                    await walk(full, nextSegs);
                }
                else if (/^page\.(tsx|jsx|ts|js)$/.test(entry.name)) {
                    const routePath = '/' + segs.join('/');
                    const rel = path.relative(repo, full).replace(/\\/g, '/');
                    out.push({
                        route: routePath === '/' ? '/' : routePath,
                        componentName: segs[segs.length - 1] || 'Home',
                        sourceFile: rel,
                        noLogin: true,
                        label: inferRouteLabel(routePath, segs[segs.length - 1] || '首页'),
                        isParameterized: routePath.includes('[')
                    });
                }
            }
        };
        await walk(root, []);
    }
    return out;
}

async function discoverStaticHtmlRoutes(repo: string, devCommand?: string): Promise<DiscoveredRoute[]> {
    const out: DiscoveredRoute[] = [];
    let serveRoot = repo;
    const dirMatch = devCommand?.match(/--directory\s+([^\s]+)/);
    if (dirMatch) {
        const candidate = path.resolve(repo, dirMatch[1]);
        if (await fileExists(candidate)) serveRoot = candidate;
    }
    const walk = async (dir: string, depth: number) => {
        if (depth > 2) return;
        let entries;
        try {
            entries = await fs.readdir(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const entry of entries) {
            if (entry.name.startsWith('.') || ['node_modules', 'assets', 'outputs', 'output', 'docs', 'qa', 'exports', 'design-previews', 'deployments', 'tmp', 'tests', 'test'].includes(entry.name)) continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                await walk(full, depth + 1);
            }
            else if (/\.html$/i.test(entry.name)) {
                const relFromServe = path.relative(serveRoot, full).replace(/\\/g, '/');
                const route = relFromServe === 'index.html'
                    ? '/'
                    : relFromServe.endsWith('/index.html')
                        ? `/${relFromServe.slice(0, -'index.html'.length)}`
                        : `/${relFromServe}`;
                out.push({
                    route,
                    componentName: entry.name,
                    sourceFile: path.relative(repo, full).replace(/\\/g, '/'),
                    noLogin: true,
                    label: inferRouteLabel(route, relFromServe),
                    isParameterized: false
                });
            }
        }
    };
    await walk(serveRoot, 0);
    return out;
}

function tokenize(str: string): string[] {
    return str
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .map(t => (t.length > 4 && t.endsWith('s') ? t.slice(0, -1) : t))
        .filter(t => t.length >= 3 && !['src', 'page', 'component', 'index', 'tsx', 'jsx', 'vue', 'css', 'scss', 'test', 'mjs', 'spec', 'dist', 'app', 'web', 'admin', 'design', 'review', 'html', 'asset'].includes(t));
}

export async function discoverCompareTargets(
    repo: string,
    baseRef: string,
    targetRef: string,
    devCommand?: string
): Promise<{ recommendedRoute: string; targets: CompareTarget[] }> {
    let [gitDiff, nextRoutes, staticRoutes] = await Promise.all([
        getBranchDiff(repo, baseRef, targetRef).catch(() => ({ files: [] as ChangedFileStat[], patch: '' })),
        discoverNextAppRoutes(repo),
        discoverStaticHtmlRoutes(repo, devCommand)
    ]);
    if (gitDiff.files.length === 0 && targetRef && targetRef !== '__working__') {
        const prevSha = await git(repo, 'rev-parse', '--verify', `${targetRef}~1`).catch(() => '');
        if (prevSha) {
            gitDiff = await getBranchDiff(repo, prevSha, targetRef).catch(() => gitDiff);
        }
    }

    const appCandidates = [
        'src/App.tsx',
        'src/App.jsx',
        'src/router/index.ts',
        'src/router.ts',
        'apps/web-admin/src/App.vue',
        'apps/web-admin/src/App.tsx'
    ];
    let reactRoutes: DiscoveredRoute[] = [];
    for (const rel of appCandidates) {
        const full = path.join(repo, rel);
        const content = await readTextSafe(full);
        if (content && content.includes('<Route')) {
            reactRoutes = [...reactRoutes, ...parseReactRouterApp(content, path.dirname(rel))];
        }
    }

    const allRoutesMap = new Map<string, DiscoveredRoute>();
    const combinedRoutes = reactRoutes.length > 0 || nextRoutes.length > 0
        ? [...reactRoutes, ...nextRoutes]
        : staticRoutes;
    for (const r of combinedRoutes) {
        if (!allRoutesMap.has(r.route)) allRoutesMap.set(r.route, r);
    }
    const allRoutes = [...allRoutesMap.values()];

    const changedFiles = gitDiff.files.filter(f => !/\.test\.|\.spec\.|__tests__/.test(f.path));
    const frontendChanged = changedFiles.filter(f => f.isFrontend || /\.(json|html|css)$/i.test(f.path));
    const relevantFiles = frontendChanged.length > 0 ? frontendChanged : changedFiles;

    if (allRoutes.length === 0 || relevantFiles.length === 0) {
        return {
            recommendedRoute: '/',
            targets: [{
                route: '/',
                label: '默认首页',
                reason: relevantFiles.length === 0 ? '两版本暂无前端文件差异' : '未识别到子路由，默认对比首页',
                noLogin: true,
                changedFiles: relevantFiles.slice(0, 5).map(f => f.path),
                score: 1
            }]
        };
    }

    // Score each discovered route against changed files + targetRef branch name tokens
    const branchTokens = new Set(tokenize(targetRef));
    const fileTokenSet = new Set<string>();
    for (const f of relevantFiles) {
        for (const t of tokenize(f.path)) fileTokenSet.add(t);
    }

    const scored: CompareTarget[] = [];
    for (const r of allRoutes) {
        // Skip parameterized routes like /projects/:id unless nothing concrete matches
        if (r.isParameterized) continue;
        if (r.route === '/admin/login' || r.route === '/account/change-password' || r.route === '/verify-contact-email') continue;

        let score = 0;
        const matchedFiles: string[] = [];
        const routeTokens = r.route === '/'
            ? []
            : [...new Set(tokenize(`${r.route} ${r.componentName} ${r.sourceFile.endsWith('.html') ? '' : r.sourceFile}`))];

        for (const f of relevantFiles.slice(0, 40)) {
            const normFile = f.path.replace(/\\/g, '/').toLowerCase();
            const normSource = r.sourceFile.toLowerCase();
            // Direct source file match (highest precision!)
            if (normSource && (normFile === normSource || normFile.startsWith(normSource + '.') || normFile.includes(normSource.replace(/\.[^.]+$/, '')))) {
                score += r.route === '/' ? 18 : 60;
                matchedFiles.push(f.path);
                continue;
            }
            // Directory / sub-page match for static HTML (e.g. buckles/app.js -> /buckles/)
            if (r.route !== '/' && r.route.endsWith('/')) {
                const seg = r.route.replace(/^\/|\/$/g, '').toLowerCase();
                if (seg && normFile.includes(`/${seg}/`)) {
                    score += 55;
                    matchedFiles.push(f.path);
                    continue;
                }
            }
            // Token overlap between changed file path and route tokens
            const fTokens = tokenize(f.path);
            let overlap = 0;
            for (const rt of routeTokens) {
                if (fTokens.includes(rt)) overlap++;
            }
            if (overlap > 0) {
                score += Math.min(36, overlap * 16);
                matchedFiles.push(f.path);
            }
        }

        // Branch name match (e.g. codex/room-design-asset-delete-ui -> /design-review/room-workspace)
        for (const rt of routeTokens) {
            if (branchTokens.has(rt)) score += 14;
        }

        // Strongly prefer no-login / design-review preview routes when matched!
        if (score > 0 && r.noLogin) {
            score += /\/design-review\//i.test(r.route) ? 35 : 12;
        }

        if (score > 0 || r.route === '/') {
            const uniqueMatched = [...new Set(matchedFiles)];
            const reason = uniqueMatched.length > 0
                ? `关联改动：${uniqueMatched.slice(0, 2).map(p => path.basename(p)).join('、')}${uniqueMatched.length > 2 ? ` 等 ${uniqueMatched.length} 个文件` : ''}`
                : r.route === '/'
                    ? '应用入口路由'
                    : '分支名称高度匹配此页面';
            scored.push({
                route: r.route,
                label: r.label,
                reason,
                noLogin: r.noLogin,
                changedFiles: uniqueMatched.slice(0, 6),
                score: r.route === '/' && score === 0 ? 1 : score
            });
        }
    }

    scored.sort((a, b) => b.score - a.score || (a.noLogin === b.noLogin ? 0 : a.noLogin ? -1 : 1));
    const topTargets = scored.slice(0, 6);
    if (!topTargets.some(t => t.route === '/')) {
        topTargets.push({
            route: '/',
            label: '默认首页',
            reason: '返回应用默认入口',
            noLogin: true,
            changedFiles: [],
            score: 0
        });
    }

    const best = topTargets[0];
    return {
        recommendedRoute: best && best.score >= 16 ? best.route : '/',
        targets: topTargets
    };
}
