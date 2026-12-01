import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2020' },
  // The computer test page (?mock) reads Rabbi Fessel's recordings from ../audio.
  server: { fs: { allow: ['..'] } },
});
