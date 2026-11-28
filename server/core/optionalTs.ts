import { createRequire } from 'node:module';
import path from 'node:path';

type TypeScript = typeof import('typescript');

const runtimeRequire = createRequire(import.meta.url);
const compilers = new Map<string, TypeScript>();

function findCompiler(requireFrom: NodeRequire): TypeScript | null {
    let resolved: string;
    try {
        resolved = requireFrom.resolve('typescript');
    }
    catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        if (code === 'MODULE_NOT_FOUND' || code === 'ERR_MODULE_NOT_FOUND') return null;
        throw error;
    }
    const compiler = compilers.get(resolved) ?? requireFrom(resolved) as TypeScript;
    compilers.set(resolved, compiler);
    return compiler;
}

export function loadOptionalTypeScript(repoPath?: string): TypeScript | null {
    return findCompiler(runtimeRequire)
        ?? (repoPath ? findCompiler(createRequire(path.resolve(repoPath, 'package.json'))) : null);
}

export function requireTypeScript(featureName: string, repoPath?: string): TypeScript {
    const compiler = loadOptionalTypeScript(repoPath);
    if (!compiler) throw new Error(`启用 ${featureName} 需要 TypeScript（可选依赖），请先安装：npm i -D typescript`);
    return compiler;
}
