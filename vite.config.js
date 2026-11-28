import { defineConfig } from 'vite';

// Tauri expects a fixed port in dev and a static build in ../dist.
export default defineConfig({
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
