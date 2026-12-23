// 基准对比用的前端构建：在网页版配置上改出桌面版的样子，见 README「和真机的差别」。
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { defineConfig, mergeConfig, type Plugin, type UserConfig } from 'vite'

import web from '../../vite.web.config'
import { API_PORT, APP_URL } from './lib/constants'

const here = fileURLToPath(new URL('.', import.meta.url))
const frontend = resolve(here, '../..')

/** 这几个文件不读 buildTarget，自己判断网页版来隐藏桌面能力。 */
const OWN_WEB_CHECK = [
  'src/shared/components/agents/shared.ts',
  'src/shared/components/connectors/consoleShared.ts'
]

/** 周期会议列表在网页版没有接口；用例给了数据（lib/calendar.ts）就用它，没给还是读取失败。 */
const RECURRING = {
  file: 'src/shared/api/HttpApi.ts',
  from: "recurringDiscover: () => notImplemented('calendar.recurringDiscover')",
  to: "recurringDiscover: async () => globalThis.__uibRecurring ?? notImplemented('calendar.recurringDiscover')"
}

/** 网页版没有的接口（反馈、更新、浏览器登录数据），用例给了就补上，见 lib/desktop.ts。 */
const EXTRA_API = {
  file: 'src/shared/api/factory.ts',
  from: '_instance = created',
  to: `for (const [group, methods] of Object.entries(globalThis.__uibApi ?? {}))
    Object.defineProperty(created, group, {
      value: Object.assign(created[group] ?? {}, methods)
    })
  _instance = created`
}
const REWRITES = [RECURRING, EXTRA_API]

const desktopFace: Plugin = {
  name: 'ui-baseline-desktop-face',
  enforce: 'pre',
  async resolveId(id, importer, options) {
    if (!id.endsWith('buildTarget')) return null
    const found = await this.resolve(id, importer, { ...options, skipSelf: true })
    if (!found?.id.endsWith('src/shared/lib/buildTarget.ts')) return null
    return resolve(here, 'shim/buildTarget.ts')
  },
  transform(code, id) {
    if (id.endsWith('src/web/main.tsx')) {
      return { code: `import ${JSON.stringify(resolve(here, 'shim/main.tsx'))}`, map: null }
    }
    const rewrite = REWRITES.find(({ file }) => id.endsWith(file))
    if (rewrite) {
      if (!code.includes(rewrite.from)) {
        this.error(`${id} 里找不到「${rewrite.from}」，更新 tests/ui-baseline/vite.config.ts`)
      }
      return { code: code.replace(rewrite.from, rewrite.to), map: null }
    }
    if (!OWN_WEB_CHECK.some((file) => id.endsWith(file))) return null
    const next = code.replace(/\?\.VITE_BUILD_TARGET\s*===\s*'web'/g, "?.VITE_BUILD_TARGET === '-'")
    if (next === code) this.error(`${id} 里找不到网页版判断，更新 tests/ui-baseline/vite.config.ts`)
    return { code: next, map: null }
  }
}

export default defineConfig(
  mergeConfig(web as UserConfig, {
    plugins: [desktopFace],
    // 桌面版的接口地址是绝对地址，有页面直接拿它 new URL()。
    define: {
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify(new URL('/api', APP_URL).href)
    },
    // 网页版配置缺省代理到 8200（装着的正式版），这里固定指向隔离后端。
    server: { proxy: { '/api': { target: `http://127.0.0.1:${API_PORT}` } } },
    cacheDir: resolve(here, '.output/vite-cache'),
    build: { outDir: resolve(here, '.output/web'), emptyOutDir: true },
    root: resolve(frontend, 'src/web')
  })
)
