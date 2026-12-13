// 失败提示的唯一出口 toastFailure，以及它的日历包装 toastCalendarFailure：
//   · 带主要动作（重试）的提示不自动消失，「复制详情」退到第二个；
//   · 不带动作的停 8 秒，动作就是「复制详情」；
//   · 重发也不会成功的错误不给「重试」；
//   · 原始报错只在「复制详情」里，并且先去掉密钥；
//   · 没有 error 对象的汇总提示（部分失败）也走这里。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { TFunction } from 'i18next'

import { toastCalendarFailure } from '../src/shared/components/calendar/lib/calendarErrorText'
import { toastFailure } from '../src/shared/lib/toastFailure'
import { __resetToastStore, useToastStore, type Toast } from '../src/shared/state/toast'

const t = ((key: string) => key) as TFunction

function apiError(message: string, code?: string, httpStatus?: number): Error {
  return Object.assign(new Error(message), { code, httpStatus })
}

const only = (): Toast => {
  const { items } = useToastStore.getState()
  expect(items).toHaveLength(1)
  return items[0]
}

let copied: string[] = []

beforeEach(() => {
  __resetToastStore()
  copied = []
  vi.stubGlobal('navigator', {
    clipboard: { writeText: (text: string) => Promise.resolve(void copied.push(text)) }
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('toastFailure', () => {
  test('不带动作：停 8 秒，动作是「复制详情」', () => {
    toastFailure({ title: '没能归档', error: apiError('boom', 'E_INTERNAL', 500), t })
    const toast = only()
    expect(toast.variant).toBe('error')
    expect(toast.title).toBe('没能归档')
    expect(toast.detail).toBe('errors.server')
    expect(toast.ttlMs).toBe(8000)
    expect(toast.action?.label).toBe('common.copyDetails')
    expect(toast.secondaryAction).toBeUndefined()
  })

  test('带「重试」：不自动消失，「复制详情」是第二个动作', () => {
    const onRetry = vi.fn()
    toastFailure({
      title: '没能归档',
      error: apiError('boom', 'E_UPSTREAM'),
      t,
      action: { label: 'common.retry', onClick: onRetry }
    })
    const toast = only()
    expect(toast.ttlMs).toBe(0)
    expect(toast.expiresAt).toBeNull()
    expect(toast.action?.label).toBe('common.retry')
    expect(toast.secondaryAction?.label).toBe('common.copyDetails')
    useToastStore.getState().runAction(toast.id)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  test('原始报错不进正文，只在「复制详情」里，密钥先去掉', async () => {
    toastFailure({
      title: '没能连接',
      error: apiError(
        '401 from upstream, Authorization: Bearer sk-ant-abcdefghijklmnop1234',
        'E_UPSTREAM'
      ),
      t
    })
    const toast = only()
    expect(`${toast.title} ${toast.detail}`).not.toContain('Bearer')
    expect(`${toast.title} ${toast.detail}`).not.toContain('E_UPSTREAM')
    useToastStore.getState().runAction(toast.id)
    await Promise.resolve()
    expect(copied).toHaveLength(1)
    expect(copied[0]).toContain('E_UPSTREAM')
    expect(copied[0]).toContain('401 from upstream')
    expect(copied[0]).not.toContain('sk-ant-abcdefghijklmnop1234')
  })

  test('detail 传 null：标题已经说清，不要第二行', () => {
    toastFailure({
      title: '草稿太大，没存上。请删掉一些附件再试',
      error: apiError('x'),
      t,
      detail: null
    })
    expect(only().detail).toBeUndefined()
  })

  test('没有 error 对象的汇总：只有标题和调用方给的说明，不编造原因', () => {
    toastFailure({ title: '3 封没能重新同步', error: null, t, detail: '其余 12 封已完成' })
    const toast = only()
    expect(toast.variant).toBe('error')
    expect(toast.detail).toBe('其余 12 封已完成')
    expect(toast.ttlMs).toBe(8000)
    expect(toast.action).toBeUndefined()
    expect(toast.secondaryAction).toBeUndefined()
  })

  test('汇总带原始明细时给「复制详情」，同样去掉密钥', async () => {
    toastFailure({
      title: '3 封没能重新同步',
      error: null,
      t,
      details: 'uid 7: timeout\nuid 9: password=hunter2'
    })
    const toast = only()
    expect(toast.detail).toBeUndefined()
    expect(toast.action?.label).toBe('common.copyDetails')
    useToastStore.getState().runAction(toast.id)
    await Promise.resolve()
    expect(copied[0]).toContain('uid 7: timeout')
    expect(copied[0]).not.toContain('hunter2')
  })
})

describe('toastCalendarFailure', () => {
  test('不带重试：和 toastFailure 一样停 8 秒，并带「复制详情」', () => {
    toastCalendarFailure({
      title: '没能删除「周会」：连不上 Exchange 日历',
      error: apiError('caldav 503', 'E_CALDAV'),
      t
    })
    const toast = only()
    expect(toast.variant).toBe('error')
    expect(toast.title).toBe('没能删除「周会」：连不上 Exchange 日历')
    // 原因已经在标题里，不再重复一行。
    expect(toast.detail).toBeUndefined()
    expect(toast.ttlMs).toBe(8000)
    expect(toast.action?.label).toBe('common.copyDetails')
  })

  test('带重试：不自动消失，第二个动作是「复制详情」', () => {
    const onRetry = vi.fn()
    toastCalendarFailure({
      title: '没能改期',
      detail: '已改回原来的时间',
      error: apiError('caldav 503', 'E_CALDAV'),
      t,
      onRetry
    })
    const toast = only()
    expect(toast.detail).toBe('已改回原来的时间')
    expect(toast.ttlMs).toBe(0)
    expect(toast.action?.label).toBe('calendar.error.retry')
    expect(toast.secondaryAction?.label).toBe('common.copyDetails')
    useToastStore.getState().runAction(toast.id)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  test.each(['E_NOT_FOUND', 'E_INVALID_ARG', 'E_OCCURRENCE_NOT_ISOLATED'])(
    '%s 重发也不会成功：不给「重试」',
    (code) => {
      toastCalendarFailure({
        title: '没能删除日程',
        error: apiError('x', code),
        t,
        onRetry: vi.fn()
      })
      const toast = only()
      expect(toast.ttlMs).toBe(8000)
      expect(toast.action?.label).toBe('common.copyDetails')
      expect(toast.secondaryAction).toBeUndefined()
    }
  )
})
