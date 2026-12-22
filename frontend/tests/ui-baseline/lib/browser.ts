import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { chromium } from '@playwright/test'

/** 项目的 Playwright 版本对应的浏览器没装时，用本机缓存里最新的 headless shell。 */
export function chromiumPath(): string | undefined {
  if (existsSync(chromium.executablePath())) return undefined
  const cache = join(homedir(), 'Library/Caches/ms-playwright')
  if (!existsSync(cache)) return undefined
  return readdirSync(cache)
    .filter((name) => name.startsWith('chromium_headless_shell-'))
    .sort()
    .reverse()
    .map((name) => join(cache, name, 'chrome-headless-shell-mac-arm64/chrome-headless-shell'))
    .find(existsSync)
}
