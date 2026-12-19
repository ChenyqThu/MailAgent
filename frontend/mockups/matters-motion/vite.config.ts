import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import tailwind from 'tailwindcss'
import autoprefixer from 'autoprefixer'
import baseConfig from '../../tailwind.config'

const frontend = path.resolve(__dirname, '../..')

// 「事项」动效原型 + 调参实验台。照 mockups/stakeholder 的约定：复用主仓 tailwind 主题
// （令牌一字不差），只把扫描范围换成本目录 + src/shared。
// base './'：产物作为托管页面发布，资源必须是相对路径，从任意子路径打开都能跑。
export default defineConfig({
  root: __dirname,
  base: './',
  resolve: {
    alias: {
      '@shared': path.join(frontend, 'src/shared'),
      '@renderer': path.join(frontend, 'src/electron/renderer')
    }
  },
  css: {
    postcss: {
      plugins: [
        tailwind({
          ...baseConfig,
          content: [
            path.join(__dirname, 'index.html'),
            path.join(__dirname, '{lab,parts,scenes,fixtures}/**/*.{ts,tsx}'),
            path.join(__dirname, 'main.tsx'),
            path.join(frontend, 'src/shared/**/*.{ts,tsx}')
          ]
        }),
        autoprefixer()
      ]
    }
  },
  plugins: [react()],
  build: {
    outDir: path.join(__dirname, 'dist'),
    emptyOutDir: true,
    // 原型一个入口打全量，不拆包
    chunkSizeWarningLimit: 1500
  },
  // 默认 5210；子任务各自用 --port <n> --strictPort 起，这里不设 strictPort。
  server: { port: 5210 }
})
