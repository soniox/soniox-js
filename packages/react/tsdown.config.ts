import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['cjs', 'esm'],
  dts: { tsc: { build: true, incremental: false } },
  sourcemap: true,
  clean: true,
  deps: {
    neverBundle: ['react', '@soniox/client'],
  },
});
