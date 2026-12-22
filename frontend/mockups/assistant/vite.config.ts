import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 端口 5211，见 .claude/launch.json 的 assistant-mockup。base 用相对路径，构建产物可以直接放到任何目录下。
export default defineConfig({
  root: __dirname,
  base: './',
  plugins: [react()],
  // 预打包会弄丢素材包里相对自身的贴图地址
  optimizeDeps: {
    exclude: ['@meowsora/bloub-core', '@meowsora/bloub-plush', '@meowsora/bloub-react']
  },
  server: { port: 5211, strictPort: true },
  build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0 }
})
