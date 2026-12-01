import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '../../..');
const output = path.resolve(import.meta.dirname, '../dist/runtime');
const installed = new Set();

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
        const locations = resolveFrom.resolve.paths(name) ?? [];
        const dependency = locations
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

collect(repo);
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
writeFileSync(path.join(output, 'package.json'), '{"type":"module"}\n');
const worker = path.join(repo, 'dist', 'cpuWorker.js');
if (existsSync(worker)) cpSync(worker, path.join(output, 'cpuWorker.js'));
for (const source of installed) {
    const relative = path.relative(repo, source);
    if (!relative.startsWith('node_modules' + path.sep)) {
        throw new Error(`运行依赖必须位于仓库 node_modules 中：${source}`);
    }
    // 保留 npm 的嵌套版本布局，每个包只复制清单递归选中的目录。
    cpSync(source, path.join(output, relative), {
        recursive: true,
        filter: entry => path.relative(source, entry).split(path.sep)[0] !== 'node_modules'
    });
}
