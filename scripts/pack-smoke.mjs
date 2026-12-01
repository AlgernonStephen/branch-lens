import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = await realpath(fileURLToPath(new URL('..', import.meta.url)));
const offline = process.argv[2] === '--offline';
assert.ok(process.argv.length === (offline ? 3 : 2), '用法：npm run smoke:pack [-- --offline]');
const version = '0.3.4';
const nodeArgs = ['--preserve-symlinks', '--no-global-search-paths'];
const tools = ['list_tasks', 'get_task', 'get_annotation', 'capture_preview', 'compare_visual',
    'report_progress', 'complete_task', 'submit_branch_report', 'submit_project_chronicle'];
const docs = ['README.md', 'CHANGELOG.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md'];
const required = ['package.json', ...docs, 'dist/cli.js', 'dist/launcher.js', 'dist/launcher.d.ts',
    'dist/vite.js', 'dist/vite.d.ts', 'dist/web/index.html', 'dist/prompts/context.md'];
const checkIds = ['node', 'git', 'packageManager', 'chrome', 'codex', 'ai', 'repo'];

function run(command, args, options = {}) {
    return execFileSync(command, args, { encoding: 'utf8', timeout: 15000, ...options }).trim();
}

function installedPackage(name, fromDir) {
    for (let dir = fromDir; dir === root || dir.startsWith(root + path.sep); dir = path.dirname(dir)) {
        if (path.basename(dir) === 'node_modules') continue;
        const candidate = path.join(dir, 'node_modules', name);
        if (existsSync(path.join(candidate, 'package.json'))) return candidate;
    }
}

async function linkRuntimeDependencies(manifest, unpacked) {
    const linked = new Set();
    const excluded = new Set(['typescript', 'zustand', 'tsx', 'vite']);
    async function visit(name, fromDir, optional = false) {
        assert.ok(!excluded.has(name), `运行时闭包包含开发依赖 ${name}`);
        const source = installedPackage(name, fromDir);
        if (!source && optional) return;
        assert.ok(source, `缺少运行依赖 ${name}（${fromDir}）`);
        if (linked.has(source)) return;
        linked.add(source);
        const dest = path.join(unpacked, path.relative(root, source));
        await mkdir(dest, { recursive: true });
        // 保留已安装依赖的嵌套解析顺序，同时避免通过整个包的软链带入未选中的 node_modules。
        for (const entry of await readdir(source, { withFileTypes: true })) {
            if (entry.name === 'node_modules') continue;
            const file = path.join(source, entry.name);
            const type = (await stat(file)).isDirectory() ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file';
            await symlink(file, path.join(dest, entry.name), type);
        }
        const pkg = JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8'));
        const optionalDeps = pkg.optionalDependencies ?? {};
        for (const dep of Object.keys(pkg.dependencies ?? {})) {
            if (!Object.hasOwn(optionalDeps, dep)) await visit(dep, source);
        }
        for (const dep of Object.keys(optionalDeps)) await visit(dep, source, true);
        for (const dep of Object.keys(pkg.peerDependencies ?? {})) {
            if (!pkg.peerDependenciesMeta?.[dep]?.optional) await visit(dep, source);
        }
    }
    for (const name of Object.keys(manifest.dependencies)) await visit(name, root);
    return linked.size;
}

function initRepo(repo, env) {
    const git = (...args) => run('git', ['-C', repo, ...args], { env });
    git('init', '-qb', 'main');
    const tree = run('git', ['-C', repo, 'hash-object', '-w', '-t', 'tree', '--stdin'], { input: '', env });
    const commit = git('-c', 'user.name=BranchLens Smoke', '-c', 'user.email=smoke@example.invalid',
        'commit-tree', tree, '-m', '冒烟测试');
    git('update-ref', 'refs/heads/main', commit);
}

async function checkStdio(cli, env, cwd) {
    const client = new Client({ name: 'branch-lens-pack-smoke', version });
    const transport = new StdioClientTransport({ command: process.execPath, args: [...nodeArgs, cli, 'mcp'],
        env, cwd, stderr: 'pipe' });
    transport.stderr?.on('data', chunk => process.stderr.write(chunk));
    try {
        await client.connect(transport, { timeout: 5000 });
        const { tools: advertised } = await client.listTools(undefined, { timeout: 5000 });
        assert.deepEqual(advertised.map(tool => tool.name).sort(), [...tools].sort());
        console.log(`MCP stdio 初始化通过，返回 ${advertised.length} 个工具。`);
    }
    finally {
        await transport.close();
    }
}

async function freePort() {
    const server = createServer();
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(error => error ? reject(error) : resolve(port));
        });
    });
}

async function checkServer(cli, env, repo, home) {
    const port = await freePort();
    const child = spawn(process.execPath, [...nodeArgs, cli, repo, '--port', String(port), '--no-open'],
        { env, cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', text => { output += text; });
    child.stderr.on('data', text => { output += text; });
    const closed = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code, signal) => resolve({ code, signal }));
    });
    const get = endpoint => fetch(`http://127.0.0.1:${port}${endpoint}`, { signal: AbortSignal.timeout(3000) });
    try {
        let health;
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
            if (child.exitCode !== null || child.signalCode !== null) throw new Error(`打包后的服务提前退出。\n${output}`);
            const res = await get('/api/health').catch(error => {
                if (error.cause?.code !== 'ECONNREFUSED') throw error;
            });
            if (res?.ok) {
                health = await res.json();
                break;
            }
            await delay(75);
        }
        assert.ok(health, `打包后的服务在规定时间内未通过健康检查。\n${output}`);
        assert.equal(health.ok, true);
        assert.equal(health.version, version);
        assert.equal(health.apiLevel, 1);
        assert.equal(health.pid, child.pid);
        assert.equal(health.port, port);
        assert.equal(health.activeRepoPath, await realpath(repo));
        const doctor = await get('/api/doctor');
        assert.equal(doctor.status, 200);
        const { checks } = await doctor.json();
        assert.deepEqual(checks.map(check => check.id), checkIds);
        for (const id of ['node', 'git', 'repo']) assert.equal(checks.find(check => check.id === id)?.status, 'ok');
        const index = await get('/');
        assert.equal(index.status, 200);
        assert.match(index.headers.get('content-type'), /^text\/html/);
        assert.match(await index.text(), /<!doctype html/i);

        const targets = await get('/api/repo/compare-targets?base=main&target=__working__');
        assert.equal(targets.status, 200);
        assert.ok((await targets.json()).allRoutes.some(page => page.route === '/guide/'));
        const reused = run(process.execPath, [...nodeArgs, cli, '--port', String(port), '--no-open'],
            { env, cwd: repo, timeout: 5000 });
        assert.match(reused, new RegExp(`已连接到运行中的枝镜（PID ${child.pid}）`));
        assert.equal((await (await get('/api/health')).json()).pid, child.pid);
        await checkStdio(cli, env, repo);
    }
    finally {
        child.kill('SIGTERM');
        const force = setTimeout(() => child.kill('SIGKILL'), 5000);
        try {
            const exit = await closed;
            assert.deepEqual(exit, { code: 143, signal: null }, `枝镜未能优雅退出。\n${output}`);
            await assert.rejects(access(path.join(home, 'runtime.json')), { code: 'ENOENT' });
        }
        finally {
            clearTimeout(force);
        }
    }
    console.log('健康检查、自检、首页、无 TypeScript 页面发现、同 PID 复用和 SIGTERM 清理通过。');
}

const temp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'branch-lens-pack-')));
try {
    const archiveDir = path.join(temp, 'pack');
    const repo = path.join(temp, 'repo');
    const home = path.join(temp, 'data');
    await mkdir(archiveDir);
    await mkdir(repo);
    const npm = process.env.npm_execpath;
    const packArgs = ['pack', '--json', '--offline', '--ignore-scripts', '--cache', path.join(temp, 'npm-cache'),
        '--pack-destination', archiveDir];
    const [packed] = JSON.parse(run(npm ? process.execPath : 'npm', npm ? [npm, ...packArgs] : packArgs, { cwd: root }));
    const tarball = path.join(archiveDir, packed.filename);
    const entries = run('tar', ['-tzf', tarball]).split(/\r?\n/);
    for (const file of required) assert.ok(entries.includes(`package/${file}`), `包内缺少 ${file}`);
    for (const entry of entries) {
        const file = entry.slice('package/'.length);
        assert.ok(entry.startsWith('package/') && (file.startsWith('dist/') || file === 'package.json' || docs.includes(file)),
            `包内含有未授权文件 ${entry}`);
        assert.ok(!/\/(?:server|test|tests|__tests__|\.supervision|scripts)\/|\/web\/src\//.test(entry), `包内含有源码或测试目录 ${entry}`);
    }
    run('tar', ['-xzf', tarball, '-C', temp]);
    const actual = (await Promise.all(entries.filter(entry => entry !== 'package/package.json')
        .map(entry => stat(path.join(temp, entry))))).reduce((size, file) => size + (file.isFile() ? file.size : 0), 0);
    console.log(`压缩包 ${(await stat(tarball)).size} 字节，核心解压体积 ${actual} 字节。`);
    assert.ok(actual < 15000000, '核心解压体积须小于 15 MB');
    const unpacked = path.join(temp, 'package');
    const manifest = JSON.parse(await readFile(path.join(unpacked, 'package.json'), 'utf8'));
    assert.equal(manifest.version, version);
    const linked = await linkRuntimeDependencies(manifest, unpacked);
    console.log(`隔离安装已软链 ${linked} 个运行时依赖，未安装 TypeScript 或其他开发依赖。`);
    const env = { ...process.env, BRANCH_LENS_HOME: home };
    delete env.NODE_PATH;
    delete env.NODE_OPTIONS;
    initRepo(repo, env);
    await mkdir(path.join(repo, 'guide'));
    await writeFile(path.join(repo, 'guide', 'index.html'), '<!doctype html><p>枝镜冒烟测试</p>');
    const cli = path.join(unpacked, 'dist', 'cli.js');
    const cliRun = (...args) => run(process.execPath, [...nodeArgs, cli, ...args], { env, cwd: repo });
    assert.equal(cliRun('--version'), version);
    assert.match(cliRun('--help'), /用法.*branch-lens/);
    assert.match(cliRun('doctor'), /枝镜环境自检/);
    run(process.execPath, [...nodeArgs, '--input-type=module', '-e', `
        import assert from 'node:assert/strict';
        import { createRequire } from 'node:module';
        import { connectOrStart, APP_VERSION, API_LEVEL } from './dist/launcher.js';
        import { connectOrStart as rootEntry } from 'branch-lens';
        import { connectOrStart as subpathEntry } from 'branch-lens/launcher';
        import { transformJsxSource } from 'branch-lens/vite';
        const require = createRequire(import.meta.url);
        for (const name of ['typescript', 'zustand', 'tsx', 'vite']) {
            assert.throws(() => require.resolve(name), { code: 'MODULE_NOT_FOUND' });
        }
        assert.equal(typeof connectOrStart, 'function');
        assert.equal(rootEntry, connectOrStart);
        assert.equal(subpathEntry, connectOrStart);
        assert.equal(APP_VERSION, ${JSON.stringify(version)});
        assert.equal(API_LEVEL, 1);
        assert.throws(() => transformJsxSource('<div />', 'src/view.jsx'), /npm i -D typescript/);
    `], { env, cwd: unpacked });
    console.log('文件白名单、CLI 版本／帮助／自检、包入口及无 TypeScript 插件提示通过。');
    if (offline) {
        await checkStdio(cli, env, repo);
        console.log('已按 --offline 模式完成离线检查，HTTP 服务验收需使用完整模式。');
    }
    else {
        await checkServer(cli, env, repo, home);
    }
}
catch (error) {
    console.error(`发布包冒烟失败：${error.message}`);
    process.exitCode = 1;
}
finally {
    await rm(temp, { recursive: true, force: true });
    await assert.rejects(access(temp), { code: 'ENOENT' });
}
