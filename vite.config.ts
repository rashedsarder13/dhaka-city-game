import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// `vite build` → dist/ (static site for any host).
// `vite build --mode single` → dist-single/index.html with JS/CSS/fonts inlined (for hosts that
// only allow inline scripts); data/ is copied beside it.
export default defineConfig(({ mode }) => ({
  root: 'app',
  base: './',
  publicDir: 'public',
  build: {
    outDir: mode === 'single' ? '../dist-single' : '../dist',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: mode === 'single' ? 100_000_000 : 4096,
    chunkSizeWarningLimit: 2000,
  },
  worker: { format: 'es' },
  plugins: mode === 'single' ? [viteSingleFile({ removeViteModuleLoader: true })] : [],
  server: { host: true },
}));
