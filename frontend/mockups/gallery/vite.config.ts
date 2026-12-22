import path from 'node:path'

import react from '@vitejs/plugin-react'
import autoprefixer from 'autoprefixer'
import type { Plugin as PostcssPlugin } from 'postcss'
import tailwind from 'tailwindcss'
import { defineConfig, type Plugin } from 'vite'

import baseConfig from '../../tailwind.config'

const frontend = path.resolve(__dirname, '../..')

const FORCED = {
  hover: 'hover',
  'focus-visible': 'focus',
  focus: 'focus',
  active: 'press'
} as const

/** 给每条 :hover、:focus-visible、:active 规则加一份 `[data-force~=…]`，状态就能固定显示。
 *  减少动效的规则同样加一份，不改系统设置也能看。 */
const forceStates: PostcssPlugin = {
  postcssPlugin: 'gallery-force-states',
  OnceExit(root) {
    root.walkAtRules('media', (media) => {
      if (!/prefers-reduced-motion:\s*reduce/.test(media.params)) return
      const copy = media.clone()
      copy.walkRules((rule) => {
        if (
          rule.parent?.type === 'atrule' &&
          'name' in rule.parent &&
          rule.parent.name === 'keyframes'
        )
          return
        rule.selectors = rule.selectors.map((s) =>
          /^(:root|html)/.test(s)
            ? s.replace(/^(:root|html)/, "$1[data-reduce='1']")
            : `:root[data-reduce='1'] ${s}`
        )
      })
      media.after(copy.nodes ?? [])
    })
    root.walkRules((rule) => {
      const extra = rule.selectors
        .map((s) =>
          s.replace(
            /(?<!\\):(focus-visible|hover|active|focus)(?![\w-])/g,
            (_, state: keyof typeof FORCED) => `[data-force~='${FORCED[state]}']`
          )
        )
        .filter((s, i) => s !== rule.selectors[i])
      if (extra.length > 0) rule.selectors = [...rule.selectors, ...extra]
    })
  }
}

/** 直接用浏览器打开本地文件时，module 脚本和带 crossorigin 的资源会被拦下。 */
const openFromDisk: Plugin = {
  name: 'gallery-open-from-disk',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler: (html) =>
      html
        .replace(/<script type="module" crossorigin/g, '<script defer')
        .replace(/ crossorigin/g, '')
  }
}

// 端口 5212，见 .claude/launch.json 的 gallery。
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
          content: [path.join(__dirname, '*.tsx'), path.join(frontend, 'src/shared/**/*.{ts,tsx}')]
        }),
        autoprefixer(),
        forceStates
      ]
    }
  },
  plugins: [react(), openFromDisk],
  server: { port: 5212, strictPort: true },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    modulePreload: false,
    chunkSizeWarningLimit: 6000,
    rollupOptions: { output: { format: 'iife', inlineDynamicImports: true } }
  }
})
