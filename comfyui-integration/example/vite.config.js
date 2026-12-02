import { defineConfig } from 'vite';
export default defineConfig({ resolve: { dedupe: ['react', 'react-dom'] }, server: { host: '0.0.0.0', allowedHosts: true, proxy: { '/api/comfy': { target: 'http://127.0.0.1:3001', changeOrigin: false } } } });
