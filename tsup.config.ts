import { defineConfig } from 'tsup';
import { cp, rm } from 'node:fs/promises';
import path from 'node:path';

export default defineConfig({
  entry: ['server/cli.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  outDir: 'dist',
  splitting: false,
  clean: false,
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
});
