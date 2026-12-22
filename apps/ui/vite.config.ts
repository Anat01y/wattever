import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Relative base: the same build works on GitHub Pages and inside the native shell.
// The native shell and the Wi-Fi remote send their own policy as well. The browser applies both.
const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; "
  + "connect-src 'self' ws: ipc: http://ipc.localhost; object-src 'none'; base-uri 'none'; form-action 'none'";
const policy = {
  name: 'content-security-policy', apply: 'build' as const,
  transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' as const }],
};

export default defineConfig({ base: './', plugins: [react(), policy], server: { port: 5199, strictPort: true } });
