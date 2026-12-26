import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { codeRunnerPlugin } from './vite-plugins/codeRunnerMiddleware';

export default defineConfig({
  plugins: [react(), codeRunnerPlugin()],
  optimizeDeps: {
    include: ['monaco-editor/esm/vs/editor/editor.api']
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false
  }
});
