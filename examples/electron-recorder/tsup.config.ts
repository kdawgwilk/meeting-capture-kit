import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    main: 'src/main.ts',
    preload: 'src/preload.ts',
  },
  format: ['cjs'],
  sourcemap: true,
  clean: true,
  target: 'node20',
  external: ['electron'],
});
