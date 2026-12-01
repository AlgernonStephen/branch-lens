import { defineConfig } from 'tsup';
import { cp, rm } from 'node:fs/promises';
import path from 'node:path';

export default defineConfig([
  {
    entry: { cli: 'server/cli.ts' },
    format: ['esm'],
    platform: 'node',
    target: 'node20',
    outDir: 'dist',
    splitting: false,
    clean: false,
    external: ['typescript'],
    banner: {
      js: '#!/usr/bin/env node',
    },
    async onSuccess() {
      const dest = path.resolve('dist/prompts');
      await rm(dest, { recursive: true, force: true });
      await cp(path.resolve('server/agent/prompts'), dest, {
        recursive: true,
        filter: (src) => !src.endsWith('.ts'),
      });
    },
  },
  {
    entry: { cpuWorker: 'server/workers/cpuWorker.ts' },
    format: ['esm'],
    platform: 'node',
    target: 'node20',
    outDir: 'dist',
    splitting: false,
    clean: false,
    external: ['typescript'],
  },
  {
    entry: { launcher: 'server/launcher.ts' },
    format: ['esm'],
    platform: 'node',
    target: 'node20',
    outDir: 'dist',
    splitting: false,
    clean: false,
    external: ['typescript'],
    dts: true,
  },
  {
    entry: { vite: 'server/vite/index.ts' },
    format: ['esm'],
    platform: 'node',
    target: 'node20',
    outDir: 'dist',
    splitting: false,
    clean: false,
    external: ['typescript'],
    dts: true,
  },
]);
