import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The UI calls `/api/...`; Vite forwards those requests to the backend on port 8787,
// so the browser sees one origin and the backend needs no CORS setup.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
});
