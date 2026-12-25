import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development the web app runs on :5173 and forwards /api to the API server on :3000.
// In production the API server serves the built app itself (same origin).
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
