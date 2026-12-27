import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const here = import.meta.dirname;

// Two windows: the main one and the feedback popup. Electron loads the built
// files straight from disk, so every asset path is relative.
export default defineConfig({
  root: path.join(here, 'ui'),
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.join(here, 'ui') } },
  build: {
    outDir: path.join(here, 'src/ui-dist'),
    emptyOutDir: true,
    rollupOptions: { input: { index: path.join(here, 'ui/index.html'), feedback: path.join(here, 'ui/feedback.html') } },
  },
});
