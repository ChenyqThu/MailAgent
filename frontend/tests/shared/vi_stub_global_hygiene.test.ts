import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, test } from 'vitest'

/**
 * 消融复现缺陷护栏（2x 复现 `unrestored_match_media_stub`）：
 * 凡在 frontend/tests/ 中调用 `vi.stubGlobal(...)` 的文件，必须配对调用
 * `vi.unstubAllGlobals()` 以防止全局桩（如 matchMedia）泄漏给后续用例。
 * 存量豁免已全部清零，任何测试文件均零容忍。
 */
const FRONTEND_ROOT = resolve(__dirname, '../..')
const TESTS_DIR = join(FRONTEND_ROOT, 'tests')

const LEGACY_ALLOWLIST = new Set<string>()

function walkTestFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) {
      walkTestFiles(p, out)
    } else if (name.endsWith('.ts') || name.endsWith('.tsx')) {
      out.push(p)
    }
  }
  return out
}

describe('vi.stubGlobal hygiene ratchet', () => {
  test('new tests calling vi.stubGlobal must call vi.unstubAllGlobals', () => {
    const offenders: string[] = []
    for (const file of walkTestFiles(TESTS_DIR)) {
      const rel = relative(FRONTEND_ROOT, file).split('\\').join('/')
      if (rel === 'tests/shared/vi_stub_global_hygiene.test.ts') continue
      if (LEGACY_ALLOWLIST.has(rel)) continue
      const src = readFileSync(file, 'utf8')
      if (/\bvi\.stubGlobal\s*\(/.test(src) && !/\bvi\.unstubAllGlobals\s*\(/.test(src)) {
        offenders.push(rel)
      }
    }
    expect(
      offenders,
      'Tests calling vi.stubGlobal() must restore globals with vi.unstubAllGlobals():\n  ' +
        offenders.join('\n  ')
    ).toEqual([])
  })
})
