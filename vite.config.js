import { defineConfig } from 'vite';

// Tauri expects a fixed port in dev and a static build in ../dist.
export default defineConfig({
  // Relative paths so the same build works in the app and as a hosted page.
  base: './',
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    target: ['chrome105', 'edge105'],
    chunkSizeWarningLimit: 2000,
    sourcemap: false,
  },
  define: { global: 'globalThis' },
});
