// @vitest-environment happy-dom
//
// 平台能力表：每次读取现算；每个能力在两种语言里都有「为什么用不了」的说明。

import { afterEach, describe, expect, test, vi } from 'vitest'

import i18n from '../../src/shared/i18n'
import { BROWSER_RESERVED_COMBOS, CAP_IDS, capReason, caps } from '../../src/shared/lib/caps'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('caps', () => {
  test('桌面构建有本机能力，没有抽屉导航', () => {
    expect(caps.aiRewrite).toBe(true)
    expect(caps.secondWindow).toBe(true)
    expect(caps.updater).toBe(true)
    expect(caps.offCanvasNav).toBe(false)
  })

  test('web 构建：本机能力都没有；读取现算，不用重新加载模块', () => {
    vi.stubEnv('VITE_BUILD_TARGET', 'web')
    for (const id of CAP_IDS) {
      expect(caps[id], id).toBe(id === 'offCanvasNav')
    }
    vi.unstubAllEnvs()
    expect(caps.aiRewrite).toBe(true)
  })

  test('没有桌面端的 IPC 时不能交给系统处理文件', () => {
    expect(caps.nativeFiles).toBe(false)
  })

  test('能列出全部能力', () => {
    expect(Object.keys(caps).sort()).toEqual([...CAP_IDS].sort())
  })
})

describe('capReason', () => {
  test('有这个能力时返回 null', () => {
    expect(capReason('aiRewrite', i18n.t)).toBeNull()
  })

  test.each(['zh-CN', 'en-US'])(
    '%s：每个能力都有原因文案，不写「网页端」「Electron」',
    (locale) => {
      const t = i18n.getFixedT(locale)
      for (const id of CAP_IDS) {
        const key = `caps.${id}.reason`
        expect(i18n.exists(key, { lng: locale, fallbackLng: false }), `${locale} ${key}`).toBe(true)
        expect(t(key), key).not.toMatch(/Electron|IPC|网页端|客户端/)
      }
    }
  )

  test('缺能力时返回当前语言的原因', () => {
    vi.stubEnv('VITE_BUILD_TARGET', 'web')
    expect(capReason('secondWindow', i18n.getFixedT('zh-CN'))).toBe('独立窗口只在桌面应用里有')
    expect(capReason('secondWindow', i18n.getFixedT('en-US'))).toBe(
      'Separate windows are only available in the desktop app'
    )
  })
})

test('浏览器占用的组合键表覆盖标签页和窗口那一组', () => {
  for (const combo of ['cmd+t', 'cmd+w', 'cmd+n', 'shift+cmd+t', 'ctrl+tab', 'cmd+1', 'cmd+9']) {
    expect(BROWSER_RESERVED_COMBOS, combo).toContain(combo)
  }
})
