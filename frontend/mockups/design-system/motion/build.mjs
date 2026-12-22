// node build.mjs：把 main.tsx 打成 ../motion.js，毛绒款的贴图放进 ../plush/。
import { cpSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = path.dirname(fileURLToPath(import.meta.url))
const front = path.resolve(here, '../../..')
const pnpm = path.join(front, 'node_modules/.pnpm')
const dir = readdirSync(pnpm).filter((n) => n.startsWith('esbuild@')).sort().at(-1)
const { build } = createRequire(import.meta.url)(path.join(pnpm, dir, 'node_modules/esbuild'))

await build({
  entryPoints: [path.join(here, 'main.tsx')],
  outfile: path.join(here, '../motion.js'),
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'chrome120',
  jsx: 'automatic',
  legalComments: 'none',
  tsconfigRaw: {},
  nodePaths: [path.join(front, 'node_modules')],
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': '__src' },
  banner: {
    js: '/* 动态图标：pqoqubbw/icons（MIT）、AnimateIcons（MIT）、Lucide（ISC）；头像：bloub（MIT）。许可全文见 licenses.txt。 */\nconst __src = new URL("plush/x", document.currentScript.src).href;'
  },
  alias: { '@shared': path.join(front, 'src/shared') }
})
cpSync(path.join(front, 'node_modules/@meowsora/bloub-react/dist/plush/assets'), path.join(here, '../plush/assets'), { recursive: true })
const texts = [
  ['pqoqubbw/icons', 'src/shared/components/icons/animated/LICENSE-pqoqubbw'],
  ['AnimateIcons', 'mockups/design-system/motion/animateicons/LICENSE'],
  ['bloub', 'node_modules/@meowsora/bloub-react/LICENSE'],
  ['lucide', 'node_modules/lucide-react/LICENSE']
]
writeFileSync(
  path.join(here, '../licenses.txt'),
  texts.map(([n, f]) => `== ${n} ==\n\n${readFileSync(path.join(front, f), 'utf8')}`).join('\n')
)
