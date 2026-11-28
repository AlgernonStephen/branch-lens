import { defineConfig, type Options } from 'tsup';
import { rm } from 'node:fs/promises';

export default defineConfig(async (): Promise<Options[]> => {
    // 两个构建并行输出到同一目录，先统一清理一次。
    await rm('dist', { recursive: true, force: true });
    return [
        {
            entry: { index: 'src/index.ts' },
            format: ['esm'],
            target: 'node20',
            dts: true,
            external: ['branch-lens/launcher', '@deepseek-ai/schemastery']
        },
        {
            entry: { client: 'src/client/index.ts' },
            format: ['iife'],
            platform: 'browser',
            target: 'es2022',
            outExtension: () => ({ js: '.js' })
        }
    ];
});
