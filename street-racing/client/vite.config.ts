import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base: the build works at a domain root (Vercel) or under any sub-path.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { target: 'es2022', chunkSizeWarningLimit: 3500 },
});
