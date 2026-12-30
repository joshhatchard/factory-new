import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const here = import.meta.dirname;

// Vite's dev server needs inline scripts that the app's CSP forbids. The built
// pages keep the policy.
const devWithoutCsp = {
  name: 'factory-dev-without-csp',
  apply: 'serve',
  transformIndexHtml: (html) => html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''),
};

// Two windows: the main one and the feedback popup. Electron loads the built
// files straight from disk, so every asset path is relative.
export default defineConfig({
  root: path.join(here, 'ui'),
  base: './',
  plugins: [react(), tailwindcss(), devWithoutCsp],
  resolve: { alias: { '@': path.join(here, 'ui') } },
  build: {
    outDir: path.join(here, 'src/ui-dist'),
    emptyOutDir: true,
    // Inlined data: fonts would be blocked by the CSP.
    assetsInlineLimit: 0,
    rollupOptions: { input: { index: path.join(here, 'ui/index.html'), feedback: path.join(here, 'ui/feedback.html') } },
  },
});
