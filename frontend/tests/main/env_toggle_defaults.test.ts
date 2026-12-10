// 默认开启的后端开关，没写进 .env 时设置页也要显示为「开」（EnvField 的 defaultOn）。
import { describe, expect, test } from 'vitest'
import { readdirSync, readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join, resolve } from 'path'

const HERE = dirname(fileURLToPath(import.meta.url))
const SETTINGS_ROOT = resolve(HERE, '../../src/shared/components/settings')
const CONFIG_PY = resolve(HERE, '../../../src/config.py')

/** config.py 里的布尔字段 → 默认值；键是环境变量名（validation_alias 优先）。 */
function backendDefaults(): Map<string, boolean> {
  const out = new Map<string, boolean>()
  const fields = readFileSync(CONFIG_PY, 'utf8').split(/\n(?= {4}[a-z0-9_]+: )/)
  for (const field of fields) {
    const m = /^ {4}([a-z0-9_]+): bool = Field\(\s*default=(True|False)/.exec(field)
    if (!m) continue
    const alias = /validation_alias="([A-Z0-9_]+)"/.exec(field)
    out.set(alias?.[1] ?? m[1].toUpperCase(), m[2] === 'True')
  }
  return out
}

function uiToggles(): Array<{ key: string; defaultOn: boolean }> {
  return readdirSync(SETTINGS_ROOT, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.tsx'))
    .flatMap((file) => [
      ...readFileSync(join(SETTINGS_ROOT, file), 'utf8').matchAll(/<EnvField\b([\s\S]*?)\/>/g)
    ])
    .filter((m) => m[1].includes('control="toggle"'))
    .map((m) => ({
      key: /envKey="([A-Z0-9_]+)"/.exec(m[1])?.[1] ?? '',
      defaultOn: /\bdefaultOn\b/.test(m[1])
    }))
}

describe('设置页开关的默认显示', () => {
  test('和 config.py 的默认值一致', () => {
    const defaults = backendDefaults()
    const toggles = uiToggles().filter(({ key }) => defaults.has(key))
    expect(toggles.map(({ key }) => key)).toEqual(
      expect.arrayContaining([
        'MAILAGENT_SSE_ENABLED',
        'BODY_DUAL_WRITE_ENABLED',
        'LLM_CACHE_ENABLED',
        'DRAFTS_SYNC_ENABLED',
        'KEEP_ALIVE_DIM'
      ])
    )
    expect(toggles.filter(({ key, defaultOn }) => defaults.get(key) !== defaultOn)).toEqual([])
  })
})
