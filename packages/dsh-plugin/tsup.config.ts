import { defineConfig } from 'tsup';

export default defineConfig({
    entry: { index: 'src/index.ts', client: 'src/client/index.ts' },
    format: ['esm'],
    target: 'node20',
    splitting: false,
    clean: true,
    dts: true,
    external: ['branch-lens/launcher', '@deepseek-ai/schemastery']
});
