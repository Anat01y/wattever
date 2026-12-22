import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Relative base: the same build works on GitHub Pages and inside the native shell.
export default defineConfig({ base: './', plugins: [react()], server: { port: 5199, strictPort: true } });
