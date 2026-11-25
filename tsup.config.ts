import { defineConfig } from 'tsup';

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
});
