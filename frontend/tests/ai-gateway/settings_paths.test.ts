// 网关里写给模型和用户看的「设置 → 大类 → 页名」必须是现在真有的页。
// 页名改了、页搬了而这里没跟上时，AI 会把人指到不存在的地方。

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import { describe, expect, test } from 'vitest'

import { ALL_SETTINGS_PAGES, splitSettingsPageId } from '@shared/lib/settingsPages'

const GATEWAY = join(__dirname, '../../src/ai-gateway')

const { settings } = JSON.parse(
  readFileSync(join(__dirname, '../../src/shared/i18n/locales/zh-CN/settings.json'), 'utf8')
) as {
  settings: {
    tabs: Record<string, string>
    pages: Record<string, Record<string, { title: string }>>
  }
}

const VALID_PATHS = ALL_SETTINGS_PAGES.map((page) => {
  const { tab, section } = splitSettingsPageId(page)
  return `设置 → ${settings.tabs[tab]} → ${settings.pages[tab][section].title}`
})

function writtenPaths(): { at: string; text: string }[] {
  return readdirSync(GATEWAY, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .flatMap((file) => {
      const path = join(GATEWAY, file)
      return readFileSync(path, 'utf8')
        .split('\n')
        .flatMap((line, i) =>
          [...line.matchAll(/(?:设置|Settings) → .*/g)].map((m) => ({
            at: `${relative(GATEWAY, path)}:${i + 1}`,
            text: m[0]
          }))
        )
    })
}

describe('网关里写死的设置位置', () => {
  test('每一处都能在设置里找到对应的页', () => {
    const written = writtenPaths()
    expect(written.length).toBeGreaterThan(0)
    expect(
      written.filter(({ text }) => !VALID_PATHS.some((valid) => text.startsWith(valid)))
    ).toEqual([])
  })
})
