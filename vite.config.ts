import { defineConfig } from 'vite'

// 前端根在 web/，构建产物 web/dist（对应 tauri.conf.json 的 frontendDist: "../web/dist"）
export default defineConfig({
  root: 'web',
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome120',
  },
})
