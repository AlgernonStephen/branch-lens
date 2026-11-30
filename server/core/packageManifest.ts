import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isPlainObject } from './input.js';

export async function readPackageManifest(directory: string) {
    try {
        const value: unknown = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
        return isPlainObject(value) ? value : undefined;
    }
    catch (error) {
        if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
    }
}

export function packageDependencies(manifest?: Record<string, unknown>) {
    return {
        ...(isPlainObject(manifest?.dependencies) ? manifest.dependencies : {}),
        ...(isPlainObject(manifest?.devDependencies) ? manifest.devDependencies : {})
    };
}
