import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api/ai': {
        target: process.env.VITE_AI_WORKER_URL || 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
});
