import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '../../..');
const output = path.resolve(import.meta.dirname, '../dist/runtime');
const installed = new Set();
const omittedDirectories = new Set(['test', 'tests', '__tests__', 'docs', 'example', 'examples', '.github']);

function collect(directory) {
    const manifest = path.join(directory, 'package.json');
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    const resolveFrom = createRequire(manifest);
    const optional = pkg.optionalDependencies ?? {};
    const names = new Set([
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(optional),
        ...Object.keys(pkg.peerDependencies ?? {}).filter(name => pkg.peerDependenciesMeta?.[name]?.optional !== true)
    ]);
    for (const name of names) {
        const dependency = (resolveFrom.resolve.paths(name) ?? [])
            .map(location => path.join(location, name))
            .find(location => existsSync(path.join(location, 'package.json')));
        if (!dependency) {
            if (name in optional) continue;
            throw new Error(`找不到 ${pkg.name} 的运行依赖 ${name}，请先执行 npm install。`);
        }
        if (installed.has(dependency)) continue;
        installed.add(dependency);
        collect(dependency);
    }
}

function keepDependencyFile(file, isDirectory, packageName) {
    const parts = file.split(path.sep);
    const name = parts.at(-1);
    if (parts[0] === 'node_modules') return false;
    if (isDirectory) return !omittedDirectories.has(name);
    if (/^(?:LICENSE|LICENCE|NOTICE|COPYING)/i.test(name)) return true;
    if (packageName === 'playwright-core' && parts[0] === 'bin') return /mac|darwin/i.test(name);
    return !/\.(?:d\.[cm]?ts|map|ts|md)$/i.test(name);
}

const before = { files: 0, bytes: 0 };
const after = { files: 0, bytes: 0 };

function copyPackage(source, target) {
    function visit(src, dest, included) {
        if (dest && included) mkdirSync(dest, { recursive: true });
        for (const entry of readdirSync(src, { withFileTypes: true })) {
            if (src === source && entry.name === 'node_modules') continue;
            const from = path.join(src, entry.name);
            const to = path.join(dest, entry.name);
            const keep = included && keepDependencyFile(path.relative(source, from), entry.isDirectory(), path.basename(source));
            if (entry.isDirectory()) {
                visit(from, to, keep);
            } else {
                const size = lstatSync(from).size;
                before.files++;
                before.bytes += size;
                if (keep) {
                    cpSync(from, to, { verbatimSymlinks: true });
                    after.files++;
                    after.bytes += size;
                }
            }
        }
    }
    visit(source, target, true);
}

collect(repo);
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
writeFileSync(path.join(output, 'package.json'), '{"type":"module"}\n');
for (const name of ['cli.js', 'cpuWorker.js', 'prompts', 'web']) {
    const file = path.join(repo, 'dist', name);
    if (existsSync(file)) cpSync(file, path.join(output, name), { recursive: true });
}
for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
    const file = path.join(repo, name);
    if (existsSync(file)) cpSync(file, path.join(output, name));
}

for (const source of installed) {
    const relative = path.relative(repo, source);
    if (!relative.startsWith('node_modules' + path.sep)) {
        throw new Error(`运行依赖必须位于仓库 node_modules 中：${relative}`);
    }
    copyPackage(source, path.join(output, relative));
}
console.log(`运行依赖精简：${before.files} → ${after.files} 个文件，${before.bytes} → ${after.bytes} 字节`);
