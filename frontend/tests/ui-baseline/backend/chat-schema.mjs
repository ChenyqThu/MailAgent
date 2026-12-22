// 建 ai_chat.db：直接跑产品里的迁移代码（chat_db/connection.ts），表结构不在这里抄一份。
// better-sqlite3 换成 node:sqlite，免得碰原生模块的 ABI。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'vite'

const here = dirname(fileURLToPath(import.meta.url))
const out = mkdtempSync(join(tmpdir(), 'ui-baseline-chat-'))
try {
  await build({
    configFile: false,
    logLevel: 'error',
    plugins: [
      {
        name: 'ui-baseline-stubs',
        enforce: 'pre',
        resolveId(id) {
          if (id === 'better-sqlite3') return join(here, 'sqlite-shim.mjs')
          if (id === '../db') return '\0stub-db'
        },
        load(id) {
          if (id === '\0stub-db')
            return "export const resolveDataRoot = () => { throw new Error('use AI_CHAT_DB_PATH') }"
        }
      }
    ],
    build: {
      ssr: resolve(here, '../../../src/electron/main/chat_db/connection.ts'),
      outDir: out,
      rollupOptions: { output: { entryFileNames: 'chat.mjs' } }
    }
  })
  const { getChatDb, closeChatDb } = await import(pathToFileURL(join(out, 'chat.mjs')).href)
  getChatDb()
  closeChatDb()
} finally {
  rmSync(out, { recursive: true, force: true })
}
