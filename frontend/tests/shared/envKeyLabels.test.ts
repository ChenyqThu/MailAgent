// 重启横幅用设置项的名称代替 env 键名。UI 里每个要重启才生效的键都得有名称。
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, test } from 'vitest'

import { ENV_KEY_LABELS, restartLabels } from '@shared/components/settings/envKeyLabels'
import i18n from '@shared/i18n'
import { NOTION_OAUTH_ENV_KEYS } from '@shared/lib/notionOauthContract'

const SHARED = resolve(__dirname, '../../src/shared')

/** 改完不进重启横幅的键：热读生效、要重新打开 App，或者只读展示。 */
const NOT_IN_BANNER = new Set([
  'IMAGE_GEN_MODEL',
  'MAILAGENT_AG_UI_MIRROR',
  'MAILAGENT_API_PORT',
  'MAILAGENT_IM_FEISHU',
  'MAILAGENT_MCP_CONNECTORS',
  'MAILAGENT_MCP_PUBLIC_URL',
  'MAILAGENT_MEM0_RETRIEVAL',
  'MAILAGENT_SKILL_CATALOG_PROMPT',
  'SSE_LOCAL_HOST',
  'SSE_LOCAL_PORT',
  'TAVILY_API_KEY'
])

function uiEnvKeys(): Set<string> {
  const keys = new Set<string>(NOTION_OAUTH_ENV_KEYS)
  const files = readdirSync(SHARED, { recursive: true, encoding: 'utf8' })
  for (const file of files.filter((f) => /\.tsx?$/.test(f))) {
    const text = readFileSync(join(SHARED, file), 'utf8')
    for (const m of text.matchAll(/envKey="([A-Z][A-Z0-9_]*)"/g)) keys.add(m[1])
    for (const m of text.matchAll(/[Pp]atch\[\s*'([A-Z][A-Z0-9_]*)'\s*\]\s*=/g)) keys.add(m[1])
    for (const call of text.matchAll(/(?:applyEnvPatch|markRestartRequired)\(\s*([{[][^}\]]*)/g)) {
      for (const m of call[1].matchAll(/'?\b([A-Z][A-Z0-9]*_[A-Z0-9_]+)\b'?\s*[:,\n\]]/g)) {
        keys.add(m[1])
      }
      if (call[1].includes("'im:feishu'")) keys.add('im:feishu')
    }
  }
  return keys
}

describe('等待重启的改动显示设置项名称', () => {
  const uiKeys = uiEnvKeys()

  test('每个要重启的键都有名称', () => {
    expect(uiKeys.size).toBeGreaterThan(80)
    const missing = [...uiKeys].filter((k) => !NOT_IN_BANNER.has(k) && !(k in ENV_KEY_LABELS))
    expect(missing).toEqual([])
  })

  test.each(['zh-CN', 'en-US'])('名称在 %s 里都有译文', async (language) => {
    await i18n.changeLanguage(language)
    const untranslated = Object.values(ENV_KEY_LABELS).filter(
      (key) => !i18n.exists(key, { lngs: [language], fallbackLng: [] })
    )
    expect(untranslated).toEqual([])
  })

  test('同名的合成一项，没登记的合成「其他设置」排在最后', async () => {
    await i18n.changeLanguage('zh-CN')
    expect(
      restartLabels(['X_ONE', 'MAILAGENT_BACKEND', 'DAVMAIL_MANAGED', 'X_TWO', 'LOG_LEVEL'], i18n.t)
    ).toEqual(['邮件账户与连接', '日志级别', '其他设置'])
  })
})
