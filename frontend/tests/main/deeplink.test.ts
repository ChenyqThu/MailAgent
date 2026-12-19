// Sprint 19 island F6 — mailagent:// deeplink 解析 + cold-start buffer.
//
// parseDeeplink 纯函数 (email/matter/calendar/kanban/llm/settings + 非法 url) +
// extractDeeplinkFromArgv (Win/Linux argv) + dispatch/sink buffer 时序.

import { afterEach, describe, expect, test } from 'vitest'

import {
  _resetDeeplinkStateForTest,
  dispatchDeeplink,
  extractDeeplinkFromArgv,
  parseDeeplink,
  setDeeplinkSink,
  type DeeplinkTarget
} from '../../src/electron/main/deeplink'

afterEach(() => {
  _resetDeeplinkStateForTest()
})

describe('parseDeeplink', () => {
  test('email with internal_id', () => {
    expect(parseDeeplink('mailagent://email/53675')).toEqual({ kind: 'email', id: 53675 })
  })

  test('email trailing slash / extra segment tolerated', () => {
    expect(parseDeeplink('mailagent://email/42/')).toEqual({ kind: 'email', id: 42 })
  })

  test('email non-numeric id → null', () => {
    expect(parseDeeplink('mailagent://email/abc')).toBeNull()
    expect(parseDeeplink('mailagent://email/')).toBeNull()
  })

  test('matter with public id (4 digits / 5+ digits)', () => {
    expect(parseDeeplink('mailagent://matter/MAT-0001')).toEqual({
      kind: 'matter',
      publicId: 'MAT-0001'
    })
    expect(parseDeeplink('mailagent://matter/MAT-12345')).toEqual({
      kind: 'matter',
      publicId: 'MAT-12345'
    })
  })

  test('matter trailing slash / extra segment / query tolerated like email（只取第一段）', () => {
    expect(parseDeeplink('mailagent://matter/MAT-0001/')).toEqual({
      kind: 'matter',
      publicId: 'MAT-0001'
    })
    expect(parseDeeplink('mailagent://matter/MAT-0001/extra')).toEqual({
      kind: 'matter',
      publicId: 'MAT-0001'
    })
    expect(parseDeeplink('mailagent://matter/MAT-0001?x=1')).toEqual({
      kind: 'matter',
      publicId: 'MAT-0001'
    })
    expect(parseDeeplink('  mailagent://matter/MAT-0001  ')).toEqual({
      kind: 'matter',
      publicId: 'MAT-0001'
    })
  })

  test('matter 缺编号 → null', () => {
    expect(parseDeeplink('mailagent://matter')).toBeNull()
    expect(parseDeeplink('mailagent://matter/')).toBeNull()
    expect(parseDeeplink('mailagent://matter?id=MAT-0001')).toBeNull()
  })

  test.each([
    ['小写前缀', 'mailagent://matter/mat-0001'],
    ['混合大小写', 'mailagent://matter/Mat-0001'],
    ['数字不足四位', 'mailagent://matter/MAT-001'],
    ['只有前缀', 'mailagent://matter/MAT-'],
    ['缺连字符', 'mailagent://matter/MAT0001'],
    ['编号后混入字母', 'mailagent://matter/MAT-0001a'],
    ['编号中混入字母', 'mailagent://matter/MAT-00a1'],
    ['数字后跟小数点', 'mailagent://matter/MAT-0001.5'],
    ['小数点在数字间', 'mailagent://matter/MAT-00.01'],
    ['数字部分为负号', 'mailagent://matter/MAT--0001'],
    ['数字部分为负号后接数字', 'mailagent://matter/MAT--1234'],
    ['正号', 'mailagent://matter/MAT-+0001'],
    ['编号前有多余字符', 'mailagent://matter/xMAT-0001'],
    ['百分号编码的换行', 'mailagent://matter/MAT-0001%0A'],
    ['百分号编码的斜杠', 'mailagent://matter/MAT-0001%2Fx'],
    ['全角数字', 'mailagent://matter/MAT-０００１'],
    ['内部数字 id', 'mailagent://matter/53675'],
    ['host 大小写不符', 'mailagent://MATTER/MAT-0001'],
    ['编号放在 host 位置', 'mailagent://MAT-0001']
  ])('matter 非法编号 → null：%s', (_label, raw) => {
    expect(parseDeeplink(raw)).toBeNull()
  })

  test('calendar with view', () => {
    expect(parseDeeplink('mailagent://calendar?view=week')).toEqual({
      kind: 'calendar',
      view: 'week'
    })
  })

  test('calendar without view', () => {
    expect(parseDeeplink('mailagent://calendar')).toEqual({ kind: 'calendar', view: undefined })
  })

  test('kanban / llm', () => {
    expect(parseDeeplink('mailagent://kanban')).toEqual({ kind: 'kanban' })
    expect(parseDeeplink('mailagent://llm')).toEqual({ kind: 'llm' })
  })

  test('settings with tab', () => {
    expect(parseDeeplink('mailagent://settings?tab=island')).toEqual({
      kind: 'settings',
      view: 'island'
    })
  })

  test('wrong scheme → null', () => {
    expect(parseDeeplink('https://email/1')).toBeNull()
    expect(parseDeeplink('notion://email/1')).toBeNull()
  })

  test('unknown host → null', () => {
    expect(parseDeeplink('mailagent://bogus/1')).toBeNull()
  })

  test('malformed / empty → null', () => {
    expect(parseDeeplink('')).toBeNull()
    expect(parseDeeplink('not a url')).toBeNull()
    // @ts-expect-error — runtime guard for non-string
    expect(parseDeeplink(null)).toBeNull()
  })
})

describe('extractDeeplinkFromArgv', () => {
  test('finds mailagent:// in argv', () => {
    const argv = ['/path/electron', '--flag', 'mailagent://email/7', 'other']
    expect(extractDeeplinkFromArgv(argv)).toBe('mailagent://email/7')
  })

  test('no deeplink → null', () => {
    expect(extractDeeplinkFromArgv(['/path/electron', '--flag'])).toBeNull()
    expect(extractDeeplinkFromArgv([])).toBeNull()
  })
})

describe('dispatch + sink buffer', () => {
  test('sink registered first → immediate dispatch', () => {
    const got: DeeplinkTarget[] = []
    setDeeplinkSink((t) => got.push(t))
    dispatchDeeplink('mailagent://email/100')
    expect(got).toEqual([{ kind: 'email', id: 100 }])
  })

  test('cold-start: dispatch before sink → buffered, flushed on sink register', () => {
    const got: DeeplinkTarget[] = []
    // dispatch arrives before sink (macOS open-url before app ready)
    dispatchDeeplink('mailagent://calendar?view=month')
    expect(got).toEqual([])
    // sink registers later (whenReady + createWindow)
    setDeeplinkSink((t) => got.push(t))
    expect(got).toEqual([{ kind: 'calendar', view: 'month' }])
  })

  test('matter target 只带校验过的 publicId，不透传原始串', () => {
    const got: DeeplinkTarget[] = []
    setDeeplinkSink((t) => got.push(t))
    dispatchDeeplink('mailagent://matter/MAT-0001/extra?x=1')
    expect(got).toEqual([{ kind: 'matter', publicId: 'MAT-0001' }])
  })

  test('非法 matter 编号不派发', () => {
    const got: DeeplinkTarget[] = []
    setDeeplinkSink((t) => got.push(t))
    dispatchDeeplink('mailagent://matter/mat-0001')
    expect(got).toEqual([])
  })

  test('invalid url not buffered', () => {
    const got: DeeplinkTarget[] = []
    dispatchDeeplink('mailagent://bogus/1')
    setDeeplinkSink((t) => got.push(t))
    expect(got).toEqual([])
  })

  test('only last pending target flushed (buffer holds one)', () => {
    const got: DeeplinkTarget[] = []
    dispatchDeeplink('mailagent://email/1')
    dispatchDeeplink('mailagent://email/2')
    setDeeplinkSink((t) => got.push(t))
    expect(got).toEqual([{ kind: 'email', id: 2 }])
  })
})
