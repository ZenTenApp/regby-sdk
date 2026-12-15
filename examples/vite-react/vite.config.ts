import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  build: { target: ['chrome85', 'edge85', 'firefox79', 'safari14.1'] },
});
