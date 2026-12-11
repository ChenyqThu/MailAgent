import { describe, expect, test } from 'vitest'

import { redactSecrets } from '../../src/shared/lib/redactSecrets'

describe('redactSecrets', () => {
  test.each([
    ['Authorization: Bearer fake-token-value', 'fake-token-value'],
    ['{"x-api-key": "fakevalue123"}', 'fakevalue123'],
    ['GET https://example.com/v1/models?key=fakevalue123&alt=1', 'fakevalue123'],
    ['incorrect key sk-fakefakefakefakefake provided', 'sk-fakefakefakefakefake'],
    ['proxy http://user:fakepass@example.com:8080', 'fakepass'],
    ['app_secret=fakevalue123', 'fakevalue123'],
    ['Authorization: Token fakevalue123', 'fakevalue123'],
    ['{"authorization": "Token fakevalue123", "x": 1}', 'fakevalue123'],
    ['{\\"authorization\\": \\"Token fakevalue123\\"}', 'fakevalue123'],
    ['Cookie: theme=dark; session=fakevalue123', 'fakevalue123'],
    ['x-auth-token: fakevalue123', 'fakevalue123'],
    ['Incorrect API key provided: fakevalue123.', 'fakevalue123']
  ])('%s', (text, secret) => {
    const out = redactSecrets(text)
    expect(out).not.toContain(secret)
    expect(out).toContain('***')
  })

  test('认不出形状的密钥，按传入的原文去掉', () => {
    expect(redactSecrets('upstream said: plainword is wrong', [' plainword ', ''])).toBe(
      'upstream said: *** is wrong'
    )
  })

  test('普通报错原样保留', () => {
    const text = 'connection failed: ECONNREFUSED 127.0.0.1:1234 (token limit 4096)'
    expect(redactSecrets(text)).toBe(text)
  })
})
