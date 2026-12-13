import { afterAll, describe, expect, test } from 'vitest'

import i18n from '@shared/i18n'
import { describeError } from '@shared/lib/describeError'

await i18n.changeLanguage('zh-CN')

afterAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

function apiError(message: string, code?: string, httpStatus?: number): Error {
  return Object.assign(new Error(message), { code, httpStatus })
}

const t = i18n.t.bind(i18n)

describe('describeError', () => {
  test('错误码翻成人话；码和原始报错只进复制详情', () => {
    const described = describeError(apiError('connect ECONNREFUSED 127.0.0.1:8200', 'E_NETWORK'), t)
    expect(described.kind).toBe('network')
    expect(described.message).toBe(i18n.t('errors.network'))
    expect(described.message).not.toContain('E_NETWORK')
    expect(described.message).not.toContain('ECONNREFUSED')
    expect(described.details).toContain('E_NETWORK')
    expect(described.details).toContain('connect ECONNREFUSED 127.0.0.1:8200')
  })

  test('服务端 JSON 里的 {code, message} 也认', () => {
    const described = describeError({ code: 'E_VERSION_CONFLICT', message: 'stale version 3' }, t)
    expect(described.kind).toBe('conflict')
    expect(described.message).toBe(i18n.t('errors.conflict'))
    expect(described.details).toContain('stale version 3')
  })

  test('没收录的码按 HTTP 状态归类', () => {
    expect(describeError(apiError('x', 'E_SOMETHING', 401), t).kind).toBe('session')
    expect(describeError(apiError('x', 'E_SOMETHING', 403), t).kind).toBe('forbidden')
    expect(describeError(apiError('x', 'E_SOMETHING', 429), t).kind).toBe('rateLimited')
    expect(describeError(apiError('x', 'E_SOMETHING', 503), t).kind).toBe('server')
    expect(describeError(apiError('x', 'E_SOMETHING', 503), t).details).toContain('503')
  })

  test('本机后台服务没认出这次请求：让用户重新打开应用，不指向账户设置', () => {
    for (const err of [
      apiError('local token required', 'E_AUTH_FAILED', 403),
      apiError('no access JWT', 'E_AUTH_FAILED', 401),
      apiError('Invalid or missing API key', 'E_AUTH')
    ]) {
      const described = describeError(err, t)
      expect(described.kind).toBe('session')
      expect(described.message).toContain('重新打开')
      expect(described.message).not.toContain('账户')
    }
  })

  test('后台按规则拒绝的操作不说成身份校验失败', () => {
    for (const message of ['mount is read-only', 'permanent deletion requires confirmation']) {
      expect(describeError(apiError(message, 'E_AUTH_FAILED', 403), t).kind).toBe('forbidden')
    }
    expect(describeError(apiError('email not allowed', 'E_AUTH_FAILED', 403), t).kind).toBe(
      'session'
    )
  })

  test('邮件账户登录失败：指向账户设置', () => {
    for (const message of [
      "SMTP AUTH failed: (535, b'Authentication failed') (token expired? cipher key mismatch?)",
      'send failed: IMAP LOGIN error: LOGIN failed (token expired?)'
    ]) {
      const described = describeError(apiError(message, 'E_UPSTREAM', 502), t)
      expect(described.kind).toBe('auth')
      expect(described.message).toContain('设置 → 账户与同步')
    }
    expect(
      describeError(apiError('connect SMTP 127.0.0.1:1025 failed', 'E_UPSTREAM'), t).kind
    ).toBe('upstream')
  })

  test('收录的码优先于 HTTP 状态', () => {
    expect(describeError(apiError('bad', 'E_INVALID_ARG', 500), t).kind).toBe('invalid')
  })

  test('认不出的错误给通用说法，原文照样进详情', () => {
    const fromCode = describeError({ code: 'E_BRAND_NEW' }, t)
    expect(fromCode.kind).toBe('generic')
    expect(fromCode.message).toBe(i18n.t('errors.generic'))
    expect(fromCode.details).toContain('E_BRAND_NEW')

    const fromString = describeError('boom', t)
    expect(fromString.kind).toBe('generic')
    expect(fromString.details).toContain('boom')
  })

  test('E_CONFLICT 和 422 没带别的信息时也有人话', () => {
    expect(describeError({ code: 'E_CONFLICT', message: 'agent id taken' }, t).kind).toBe(
      'conflict'
    )
    expect(describeError(apiError('x', 'E_SOMETHING', 422), t).kind).toBe('invalid')
  })

  test('codeText：领域自己的码用自己的说法，按错误码或 HTTP 状态覆盖', () => {
    const taken = describeError(apiError("agent 'weekly' already exists", 'E_CONFLICT', 409), t, {
      codeText: { E_CONFLICT: '这个 ID 已经被别的 Agent 用了，换一个再保存。' }
    })
    expect(taken.kind).toBe('conflict')
    expect(taken.message).toBe('这个 ID 已经被别的 Agent 用了，换一个再保存。')
    expect(taken.details).toContain('E_CONFLICT')
    expect(taken.details).toContain("agent 'weekly' already exists")

    const byStatus = describeError(apiError('regex: unterminated group', 'E_INVALID_ARG', 422), t, {
      codeText: { 422: '触发条件里的正则写错了，请检查括号是否成对。' }
    })
    expect(byStatus.message).toBe('触发条件里的正则写错了，请检查括号是否成对。')

    const codeWins = describeError(apiError('x', 'E_CONFLICT', 409), t, {
      codeText: { E_CONFLICT: '按码', 409: '按状态' }
    })
    expect(codeWins.message).toBe('按码')
  })

  test('codeText 没覆盖到的码照常走通用说法', () => {
    const described = describeError(apiError('x', 'E_NETWORK'), t, {
      codeText: { E_CONFLICT: '撞名了' }
    })
    expect(described.message).toBe(i18n.t('errors.network'))
  })

  test('跟随界面语言', async () => {
    await i18n.changeLanguage('en-US')
    const described = describeError(apiError('x', 'E_UPSTREAM'), i18n.t.bind(i18n))
    expect(described.message).toBe(
      "The mail server or an outside service isn't responding. Retry in a moment."
    )
  })
})
