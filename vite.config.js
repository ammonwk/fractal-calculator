import { defineConfig } from 'vite';

export default defineConfig({
    esbuild: { jsx: 'automatic' },
    define: { global: 'globalThis' }, // MathQuill expects one
    server: { proxy: { '/api': 'http://localhost:3000' } }, // service/, if it's running
    test: { include: ['tests/*.test.js'], testTimeout: 30000 }, // the scout is a lot of arithmetic
});
