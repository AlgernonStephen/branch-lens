import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import type { TestContext } from 'node:test';
import { buildImportGraph, traceAffectedEntries } from './importGraph.js';
import { promises as fs } from 'node:fs';
import { discoverCompareTargets } from './routeFinder.js';
import { testEnv } from '../test/reportFixture.js';

async function fixture(t: TestContext, files: Record<string, string>) {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'branch-lens-pages-'));
    t.after(() => fs.rm(repo, { recursive: true, force: true }));
    const write = async (file: string, value: string) => {
        const full = path.join(repo, file);
        await fs.mkdir(path.dirname(full), { recursive: true });
        await fs.writeFile(full, value);
    };
    for (const [file, content] of Object.entries(files)) await write(file, content);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    git('add', '.');
    // 以临时索引的树对象作为基线，无需提交。
    const base = git('write-tree');
    function revisionPair() {
        const commit = (...args: string[]) => git('-c', 'user.name=路由测试', '-c', 'user.email=routes@example.invalid',
            'commit-tree', ...args, '-m', '页面路由测试');
        const previous = commit(base);
        git('add', '.');
        return [previous, commit(git('write-tree'), '-p', previous)] as const;
    }
    return { repo, base, write, revisionPair, discover: () => discoverCompareTargets(repo, base, '__working__') };
}

test('同一提交复用路由静态分析，配置参数、目录和新提交分别生效', async t => {
    const files = await fixture(t, {
        'src/App.tsx': 'export const App = () => <Router.Route path="/items/:id" element={<Details />} />;',
        'src/mock/items.ts': 'export const item = { id: 42 };',
        'one/index.html': '<h1>一</h1>', 'two/index.html': '<h1>二</h1>'
    });
    const [base, target] = files.revisionPair();
    const trace = path.join(files.repo, '.git', 'trace.jsonl');
    testEnv(t, 'GIT_TRACE2_EVENT', trace);
    const routes = (ref: string, directory: string, id?: string) => discoverCompareTargets(files.repo, base, ref, {
        devCommand: `serve --directory ${directory}`, routeParams: id ? { id } : {}
    });
    const first = await routes(target, 'one', 'override');
    assert.ok(first.allRoutes.some(route => route.resolvedRoute === '/items/override'));
    assert.ok(first.allRoutes.some(route => route.sourceFile === 'one/index.html'));
    assert.match(await fs.readFile(trace, 'utf8'), /"ls-tree"/);
    await fs.writeFile(trace, '');
    const next = await routes(target, 'one');
    assert.ok(next.allRoutes.some(route => route.resolvedRoute === '/items/42'));
    assert.doesNotMatch(await fs.readFile(trace, 'utf8'), /"ls-tree"|"cat-file"|--no-textconv/);
    assert.ok((await routes(target, 'two')).allRoutes.some(route => route.sourceFile === 'two/index.html'));
    await files.write('src/App.tsx', 'export const App = () => <Route path="/changed" element={<Details />} />;');
    const [, newTarget] = files.revisionPair();
    const changed = await routes(newTarget, 'one');
    assert.ok(changed.allRoutes.some(route => route.route === '/changed'));
    assert.ok(!changed.allRoutes.some(route => route.route === '/items/:id'));
});

test('房间组件变更时推荐免登录设计审查页', async t => {
    const f = await fixture(t, {
        'src/App.tsx': `import RoomWorkspace from './RoomWorkspace';
          export default <Routes>
            <Route path="/room/:roomId" element={<RequireAuth><RoomWorkspace /></RequireAuth>} />
            <Route path="/design-review/room-workspace" Component={RoomWorkspace} />
          </Routes>;`,
        'src/RoomWorkspace.tsx': 'export default function RoomWorkspace() { return <div>效果图</div>; }'
    });
    await f.write('src/RoomWorkspace.tsx', 'export default function RoomWorkspace() { return <div>效果图与素材</div>; }');
    const res = await discoverCompareTargets(f.repo, ...f.revisionPair());
    assert.equal(res.recommendedRoute, '/design-review/room-workspace');
    assert.ok(res.targets.some(target => target.route === res.recommendedRoute && target.noLogin));
    assert.ok(res.allRoutes.some(page => page.route === '/room/:roomId' && page.affected && !page.noLogin));
});

test('静态多页预览使用指定服务目录，推荐与变更相邻的扣件子页', async t => {
    const f = await fixture(t, {
        'site/dist/index.html': '<p>展厅入口</p>',
        'site/dist/buckles/index.html': '<p>扣件目录</p>',
        'site/dist/buckles/filters.js': 'const filters = [];',
        'site/dist/zippers/index.html': '<p>拉链目录</p>'
    });
    await f.write('site/dist/buckles/filters.js', 'const filters = ["颜色"];');
    const res = await discoverCompareTargets(f.repo, ...f.revisionPair(),
        'python3 -m http.server {port} --bind 127.0.0.1 --directory site/dist');
    assert.equal(res.recommendedRoute, '/buckles/');
    assert.deepEqual(res.allRoutes.find(page => page.route === '/buckles/')?.changedFiles, ['site/dist/buckles/filters.js']);
});

test('JSX 嵌套、index、守卫、对象 children/lazy 和 pathname 组成全仓目录，深层样式可独立推荐页面', async t => {
    const f = await fixture(t, {
        'tsconfig.json': '{ /* aliases */ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }',
        'src/App.tsx': `import Shelf from '@/screens/Shelf';
          import Home from '@/screens/Home'; import About from '@/screens/About';
          export function App() {
            if (location.pathname.replace(/\\/$/, '') === '/preview/shelf') return <About />;
            return <Routes><Route path="/library" element={<RequireAuth><Layout /></RequireAuth>}>
              <Route index element={<Home />} /><Route path="books" Component={Shelf}/>
            </Route><Route path="/about" element={<About />} /></Routes>;
          }`,
        'packages/desk/src/routes.tsx': `import About from '@/screens/About';
          export const routes = [{ path: '/data', children: [
            { index: true, Component: About }, { path: 'details/:id', lazy: () => import('@/screens/About') }
          ]}]; export const router = createBrowserRouter(routes);`,
        'src/screens/Shelf.tsx': "import Card from '@/parts/Card'; export default () => <Card/>;",
        'src/screens/Home.tsx': "export default () => <h1/>;",
        'src/screens/About.tsx': "export default () => <p/>;",
        'web/src/hash.ts': "const routes = [{path:'/hash/:id', Component: Page}]; createHashRouter(routes); export default routes;",
        'client/src/memory.ts': "createMemoryRouter([{path:'/memory/*', Component: Page}]);",
        'frontend/src/plain.ts': "export function pages() {return useRoutes([{path:'/plain', Component: Page}]);}",
        'src/parts/Card/index.tsx': "import './panel.scss'; export default () => <div/>;",
        'src/parts/Card/panel.scss': "@use 'palette';",
        'src/parts/Card/_palette.scss': '$color: red;',
        'src/ignored.test.tsx': 'const nope = <Route path="/test-only" Component={Test}/>;',
        'build/pages/junk.tsx': 'export default () => 0;'
    });
    await f.write('src/parts/Card/_palette.scss', '$color: blue;');
    const { allRoutes, recommendedRoute, targets } = await f.discover();
    assert.deepEqual(allRoutes.map(r => r.route).sort(),
        ['/about', '/data', '/data/details/:id', '/hash/:id', '/library', '/library/books', '/memory/*', '/plain', '/preview/shelf']);
    assert.ok(targets.some(t => t.route === '/memory/1'));
    assert.ok(targets.some(t => t.route === '/#/hash/1'));
    assert.equal(recommendedRoute, '/library/books');
    const shelf = allRoutes.find(r => r.route === recommendedRoute)!;
    assert.equal(shelf.sourceFile, 'src/screens/Shelf.tsx');
    assert.equal(shelf.dependencyDepth, 3);
    assert.deepEqual(shelf.changedFiles, ['src/parts/Card/_palette.scss']);
    assert.deepEqual(allRoutes.filter(p => p.affected).map(p => p.route), ['/library/books']);
    assert.equal(allRoutes.find(p => p.route === '/library')!.sourceFile, 'src/screens/Home.tsx');
    assert.equal(shelf.noLogin, false);
    assert.equal(allRoutes.find(p => p.route === '/about')!.noLogin, true);
    assert.equal(allRoutes.find(p => p.route === '/preview/shelf')!.sourceFile, 'src/screens/About.tsx');
    const lazy = allRoutes.find(r => r.route === '/data/details/:id')!;
    assert.equal(lazy.sourceFile, 'src/screens/About.tsx');
    assert.equal(lazy.resolvedRoute, '/data/details/1');
    assert.ok(targets.some(t => t.route === lazy.resolvedRoute && t.routeTemplate === lazy.route));
    await f.write('src/parts/Card/index.tsx', "import './panel.scss'; export default () => <section/>;");
    const result = await f.discover();
    assert.equal(result.recommendedRoute, '/library/books');
    assert.equal(result.targets[0].dependencyDepth, 1);
    assert.deepEqual(result.targets[0].changedFiles.sort(), ['src/parts/Card/_palette.scss', 'src/parts/Card/index.tsx']);
});

test('Next App 分组、祖先 layout 和 Pages Router 生效，参数依次采用模板覆盖、命名参数、fixture 和默认值', async t => {
    const f = await fixture(t, {
        'src/app/(team)/teams/layout.tsx': 'export default function Layout({children}) { return children; }',
        'src/app/(team)/teams/page.tsx': 'export default () => 0;',
        'src/app/(team)/teams/[projectId]/page.tsx': 'export default () => 0;',
        'src/app/(team)/unrelated/page.tsx': 'export default () => 0;',
        'pages/blog/[...slug].tsx': 'export default () => 0;',
        'pages/other/[missing].js': 'export default () => 0;',
        'pages/index.tsx': 'export default () => 0;',
        'pages/api/me.ts': 'export default () => 0;',
        'src/pages/_app.tsx': '', 'src/pages/_document.tsx': '', 'pages/_error.tsx': '',
        'tests/fixtures/list.json': '{"projectId": 73, "slug": "intro/first"}'
    });
    await f.write('src/app/(team)/teams/layout.tsx', 'export default ({children}) => <main>{children}</main>;');
    const { allRoutes, recommendedRoute } = await f.discover();
    assert.equal(recommendedRoute, '/teams');
    assert.deepEqual(allRoutes.filter(p => p.affected).map(p => p.route).sort(), ['/teams', '/teams/[projectId]']);
    assert.deepEqual(allRoutes.map(p => p.resolvedRoute).sort(), ['/', '/blog/intro/first', '/other/1', '/teams', '/teams/73', '/unrelated']);
    assert.ok(allRoutes.every(r => r.framework === 'nextjs'));
    const team = allRoutes.find(r => r.isParameterized && r.affected)!;
    assert.equal(team.dependencyDepth, 1);
    assert.deepEqual(team.paramNames, ['projectId']);
    const configured = await discoverCompareTargets(f.repo, f.base, '__working__', { routeParams: {
        projectId: '45', '/teams/[projectId]': '/teams/91', slug: 'new/post'
    } });
    assert.deepEqual(configured.allRoutes.find(r => r.route === team.route)?.sampleParams, { projectId: '91' });
    assert.ok(configured.targets.some(t => t.route === '/teams/91'));
    assert.ok(configured.targets.some(t => t.route === '/blog/new/post'));
});

test('Vue Router 静态和异步组件、SFC 样式和脚本、Nuxt pages、jsconfig 别名参与同一依赖图', async t => {
    const f = await fixture(t, {
        'jsconfig.json': '{"compilerOptions":{"baseUrl":"apps/site/src","paths":{"@ui/*":["parts/*"]}}}',
        'apps/site/src/router.ts': `import { createRouter } from 'vue-router';
            import Start from './views/Start.vue';
            const routes = [{path: '/workspace', component: Start, children: [
                {path:'rooms/:roomId', component:()=>import('./pages/Room.vue'), meta: {requiresAuth: true}}
            ]}]; export default createRouter({routes});`,
        'apps/site/src/views/Start.vue': '<template>首页</template>',
        'apps/site/src/pages/Room.vue': "<script setup>import Panel from '@ui/Panel.vue';</script>",
        'apps/site/src/parts/Panel.vue': "<script src='./useRoom.mjs'></script><style lang='less'>@import './panel.less';</style>",
        'apps/site/src/parts/useRoom.mjs': "export * from './data';",
        'apps/site/src/parts/data/index.js': 'export const count = 1;',
        'apps/site/src/parts/panel.less': '@import url(./accent.css);',
        'apps/site/src/parts/accent.css': 'a { color: red; }',
        'frontend/src/pages/catalog/[slug].vue': '<template>页面</template>',
        'mock/data.ts': "export const room = {roomId: 'r01', slug: 'chairs'};"
    });
    await f.write('apps/site/src/parts/data/index.js', 'export const count = 2;');
    await f.write('apps/site/src/parts/accent.css', 'a { color: blue; }');
    const { recommendedRoute, allRoutes } = await f.discover();
    assert.equal(recommendedRoute, '/workspace/rooms/r01');
    const room = allRoutes.find(r => r.resolvedRoute === recommendedRoute)!;
    assert.equal(room.framework, 'vue-router');
    assert.ok(!allRoutes.some(p => p.route === '/Room'));
    assert.equal(room.noLogin, false);
    assert.equal(room.dependencyDepth, 3);
    assert.deepEqual(room.changedFiles.sort(), ['apps/site/src/parts/accent.css', 'apps/site/src/parts/data/index.js']);
    assert.equal(allRoutes.find(r => r.route === '/workspace')!.sourceFile, 'apps/site/src/views/Start.vue');
    assert.equal(allRoutes.find(r => r.framework === 'nuxt')!.resolvedRoute, '/catalog/chairs');
    const limited = traceAffectedEntries(await buildImportGraph(f.repo), ['apps/site/src/parts/data/index.js'], 2);
    assert.equal(limited.has(room.sourceFile), false);
    assert.equal(limited.get('apps/site/src/parts/Panel.vue')!.depth, 2);
});
