// 工具失败结果的人话：认出 [E_XXX] 码；外部服务的码有专门说法；没有码的原文照旧给摘要。

import { describe, expect, test } from 'vitest'

import i18n from '@shared/i18n'
import { describeToolError } from '@shared/assistant/tools/_cardShell.lib'

await i18n.changeLanguage('zh-CN')
const t = i18n.t.bind(i18n)

describe('describeToolError', () => {
  test('外部服务连不上：说人话，原文只进详情', () => {
    const d = describeToolError({ error: '[E_KOS_NETWORK] MCP request failed: ECONNRESET' }, t)
    expect(d?.message).toBe(t('chat.toolError.connectorUnreachable'))
    expect(d?.message).not.toContain('E_KOS_NETWORK')
    expect(d?.details).toContain('code: E_KOS_NETWORK')
    expect(d?.details).toContain('MCP request failed')
  })

  test('通用码走 describeError', () => {
    const d = describeToolError({ error: '[E_NOT_FOUND] 邮件不存在' }, t)
    expect(d?.message).toBe(t('errors.notFound'))
  })

  test('没有码、也认不出的原文：照旧显示摘要', () => {
    expect(describeToolError({ error: 'boom' }, t)?.message).toBe('boom')
  })

  test('报错本身是 JSON：取里面给人看的那一句', () => {
    const d = describeToolError({ error: '{"error":{"message":"会议室已被占用"},"trace":"x1"}' }, t)
    expect(d?.message).toBe('会议室已被占用')
  })

  test('JSON 里读不出一句话：给通用说法，原文只进详情', () => {
    const raw = '{"status":502,"trace":"x1"}'
    const d = describeToolError({ error: raw }, t)
    expect(d?.message).toBe(t('errors.generic'))
    expect(d?.details).toContain('"trace":"x1"')
  })

  test('不是失败结果时返回 null', () => {
    expect(describeToolError({ ok: true }, t)).toBeNull()
    expect(describeToolError(undefined, t)).toBeNull()
  })
})
