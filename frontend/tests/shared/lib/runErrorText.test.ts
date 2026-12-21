import { describe, expect, test } from 'vitest'

import i18n from '@shared/i18n'
import { runErrorDetails, runErrorText } from '@shared/lib/runErrorText'

await i18n.changeLanguage('zh-CN')

describe('runErrorText', () => {
  test('known codes read as text; gateway HTTP codes share one entry', () => {
    const t = i18n.t.bind(i18n)
    expect(runErrorText('E_RUN_TIMEOUT', t)).toBe('运行超时，AI 在时限内没有完成')
    expect(runErrorText('E_GATEWAY_HTTP_502', t)).toBe('AI 服务请求失败')
  })

  test('事项派发的失败码也有自己的说法', () => {
    const t = i18n.t.bind(i18n)
    for (const code of ['no_report', 'claim_expired', 'E_ENQUEUE_FAILED']) {
      expect(runErrorText(code, t)).toBe(i18n.t(`runErrors.${code}`))
      expect(runErrorText(code, t)).not.toBe(code)
    }
  })

  test('两个预算码有自己的说法，不落到「运行出错」', () => {
    const t = i18n.t.bind(i18n)
    expect(runErrorText('E_BUDGET_TASK', t)).toBe('任务费用到了上限')
    expect(runErrorText('E_BUDGET_DAILY', t)).toBe('今天的任务预算已用完')
  })

  test('codes runErrors does not list fall back to describeError, never the raw code', () => {
    const t = i18n.t.bind(i18n)
    expect(runErrorText('E_NETWORK', t)).toBe(i18n.t('errors.network'))
  })

  // 这些位置都是行内短标签，没有「复制详情」按钮：不能叫用户去点一个不存在的按钮。
  test('认不出的码只说「运行出错」，不提复制详情', () => {
    const t = i18n.t.bind(i18n)
    for (const code of ['E_SOMETHING_NEW', 'E_INTERNAL']) {
      const text = runErrorText(code, t)
      expect(text).toBe(i18n.t('runErrors.E_RUN_ERROR'))
      expect(text).not.toContain(i18n.t('common.copyDetails'))
    }
  })

  test('「错误码: 说明」形式的原文按错误码翻译；配置不可用时说清怎么办', () => {
    const t = i18n.t.bind(i18n)
    expect(runErrorText('E_RUN_TIMEOUT: exceeded 600s', t)).toBe(runErrorText('E_RUN_TIMEOUT', t))
    expect(runErrorText('E_SPEC_AGENT_INVALID', t)).toBe(
      i18n.t('agents.custom.runs.specInvalidHint')
    )
  })
})

// issue #78 — 「复制详情」要带上原因原文，不然复制出来的仍只是一个码。
describe('runErrorDetails', () => {
  test('码 + 原因两行；原因缺失 / 空白时就是码本身', () => {
    expect(
      runErrorDetails({ error: 'E_AGENT', errorMessage: 'HTTP 503 server_is_overloaded' })
    ).toBe('E_AGENT\nHTTP 503 server_is_overloaded')
    expect(runErrorDetails({ error: 'E_AGENT', errorMessage: null })).toBe('E_AGENT')
    expect(runErrorDetails({ error: 'E_AGENT', errorMessage: '  ' })).toBe('E_AGENT')
    expect(runErrorDetails({ error: 'E_AGENT' })).toBe('E_AGENT')
    expect(runErrorDetails({ error: null, errorMessage: 'boom' })).toBe('boom')
  })
})
