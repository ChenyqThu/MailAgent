import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, test } from 'vitest'

/**
 * 消融复现缺陷护栏（2x 复现 `unrestored_match_media_stub`）：
 * 凡在 frontend/tests/ 中调用 `vi.stubGlobal(...)` 的文件，必须配对调用
 * `vi.unstubAllGlobals()` 以防止全局桩（如 matchMedia）泄漏给后续用例。
 * 存量 26 处记为只减不增棘轮，新测试文件零容忍。
 */
const FRONTEND_ROOT = resolve(__dirname, '../..')
const TESTS_DIR = join(FRONTEND_ROOT, 'tests')

const LEGACY_ALLOWLIST = new Set([
  'tests/components/AiTabProviderGating.test.tsx',
  'tests/components/DetachedShell.test.tsx',
  'tests/components/GroupChat.test.tsx',
  'tests/components/ModelSelectItems.test.tsx',
  'tests/components/ModelServicesSection.test.tsx',
  'tests/components/ModelServicesWorkbench.test.tsx',
  'tests/components/SearchTabPage.test.tsx',
  'tests/components/SearchTabPageLibrary.test.tsx',
  'tests/components/tabs/TabStrip.test.tsx',
  'tests/setup.ts',
  'tests/shared/MattersP5Renderer.test.tsx',
  'tests/shared/StandingDocsSection.test.tsx',
  'tests/shared/SystemCapabilitiesSection.test.tsx',
  'tests/shared/active-chat.test.ts',
  'tests/shared/active-email.test.ts',
  'tests/shared/assistant/assistant-modal-state.test.ts',
  'tests/shared/assistant/sidebar_width_min.test.ts',
  'tests/shared/auto-title-settings.test.ts',
  'tests/shared/email-filter.test.ts',
  'tests/shared/search-history.test.ts',
  'tests/shared/tab-workspace-bridge.test.ts',
  'tests/shared/tab-workspace.test.ts',
  'tests/shared/tabRouteSync.test.ts',
  'tests/shared/tabShortcuts.test.ts',
  'tests/shared/useLlmModels.test.ts',
  'tests/shared/useSessionModelPreference.test.tsx'
])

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
