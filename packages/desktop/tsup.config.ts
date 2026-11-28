import { defineConfig } from 'tsup';
import corePackage from '../../package.json';

export default defineConfig([
    {
        entry: { main: 'src/main.ts' },
        format: 'esm',
        platform: 'node',
        target: 'node22',
        splitting: false,
        noExternal: ['branch-lens/launcher'],
        external: ['electron', ...Object.keys(corePackage.dependencies)]
    },
    {
        entry: { preload: 'src/preload.ts' },
        format: 'cjs',
        outExtension: () => ({ js: '.cjs' }),
        platform: 'node',
        target: 'node22',
        splitting: false,
        external: ['electron']
    }
]);
