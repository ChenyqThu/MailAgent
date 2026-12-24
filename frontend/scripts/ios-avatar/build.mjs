// 生成 iPhone 版用的助手形象：ios/MailAgent/Avatar/ 里的脚本和贴图。
// 升级素材库，或者改了形状、颜色、表情、动作表以后重跑：node frontend/scripts/ios-avatar/build.mjs
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'vite'

const here = dirname(fileURLToPath(import.meta.url))
const frontend = resolve(here, '../..')
const out = resolve(frontend, '../ios/MailAgent/Avatar')
const react = realpathSync(join(frontend, 'node_modules/@meowsora/bloub-react'))
// 毛绒款是 bloub-react 的依赖，不是本项目的直接依赖
const plush = dirname(
  createRequire(join(react, 'package.json')).resolve('@meowsora/bloub-plush')
)
const words = (file) =>
  JSON.parse(readFileSync(join(frontend, 'src/shared/i18n/locales/zh-CN', file), 'utf8'))
const { styleNames, presetNames, shapeNames, colorNames, expressionNames } =
  words('agents.json').agents.avatar
const { markState: stateNames } = words('core.json').agentActivity

export async function bundle() {
  const [{ output }] = await build({
    configFile: false,
    root: frontend,
    logLevel: 'error',
    define: {
      __NAMES__: JSON.stringify({
        styleNames,
        presetNames,
        shapeNames,
        colorNames,
        expressionNames,
        stateNames
      })
    },
    resolve: {
      alias: [
        { find: '@shared', replacement: join(frontend, 'src/shared') },
        { find: '@meowsora/bloub-plush/dist', replacement: plush }
      ]
    },
    plugins: [
      {
        name: 'native-textures',
        enforce: 'pre',
        resolveId: (id, from) =>
          from?.startsWith(plush) && ['./image.js', './tintImage.js'].includes(id)
            ? join(here, 'textures.js')
            : null
      }
    ],
    build: {
      write: false,
      target: 'safari18',
      minify: 'esbuild',
      lib: { entry: join(here, 'avatar.js'), formats: ['iife'], name: 'avatar' }
    }
  })
  return output[0].code
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'avatar.js'), await bundle())
  const shapes = Object.keys(shapeNames).map((shape) => `shape-${shape}.webp`)
  // 自选形象的两只眼睛都用这一张，横竖各一版
  for (const file of [...shapes, 'ball.webp', 'fred-eye0-x.webp', 'fred-eye0-y.webp']) {
    copyFileSync(join(react, 'dist/plush/assets', file), join(out, file))
  }
  copyFileSync(join(plush, '../LICENSE'), join(out, 'bloub-license.txt'))
}
