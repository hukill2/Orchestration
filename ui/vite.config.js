import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const tailnetHosts = [
  'bubbles.tail43c543.ts.net',
  '.tail43c543.ts.net'
];

export default defineConfig({
  plugins: [react()],
  server: {
    allowedHosts: tailnetHosts,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, '')
      },
      '/ws': {
        target: 'ws://localhost:4000',
        ws: true,
        changeOrigin: true
      }
    }
  }
});
