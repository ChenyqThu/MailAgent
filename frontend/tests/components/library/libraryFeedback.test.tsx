// @vitest-environment happy-dom
//
// 资料库失败说什么、谁改的显示成什么、别处改了文件界面怎么跟上。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

const { onEvent } = vi.hoisted(() => ({
  onEvent: { current: (_ev: unknown): void => undefined }
}))

vi.mock('@shared/hooks/useMailApi', () => {
  const api = {
    events: {
      status: () => Promise.reject(new Error('off')),
      onStatus: () => () => undefined,
      onEvent: (handler: (ev: unknown) => void) => {
        onEvent.current = handler
        return () => undefined
      }
    },
    chat: {}
  }
  return { useMailApi: () => api }
})

import i18n from '@shared/i18n'
import { ERROR_REASONS } from '@shared/libraryConstants'
import { knownActorLabel, libraryErrorText } from '@shared/components/library/fileMeta'
import { renamedOnConflict } from '@shared/components/library/hooks'
import { useEventBridge } from '@shared/hooks/useEventBridge'

await i18n.changeLanguage('zh-CN')
const t = i18n.t.bind(i18n)

afterEach(cleanup)

describe('libraryErrorText', () => {
  test('每个服务端原因都有对应的话，不露原始报错，也没有没填上的占位', () => {
    for (const reason of ERROR_REASONS) {
      const text = libraryErrorText(
        Object.assign(new Error('raw'), {
          code: 'E_INVALID_STATE',
          data: { reason, file_count: 30000, label: '工作区' }
        }),
        t
      )
      expect(text, reason).not.toMatch(/raw|library\.|[{}]/)
    }
  })

  test('资料库拒绝处理的文件：不说成账户登录有问题', () => {
    const blocked = { ok: false, code: 'E_AUTH_FAILED', message: 'never opened from the app' }
    const denied = Object.assign(new Error("denied suffix '.key'"), { code: 'E_AUTH_FAILED' })
    for (const err of [blocked, denied]) {
      expect(libraryErrorText(err, t)).toBe(t('library.error.notAllowed'))
    }
  })

  test('不认识的原因按错误码说', () => {
    const err = Object.assign(new Error('raw'), {
      code: 'E_INVALID_STATE',
      data: { reason: 'from_the_future' }
    })
    expect(libraryErrorText(err, t)).toBe(t('library.toast.actionFailed'))
  })
})

test('改动者：你、应用之外、通用 Agent 有自己的说法，自定义 Agent 另查名字', () => {
  expect(knownActorLabel('user', t)).toBe('你')
  expect(knownActorLabel('external', t)).toBe('应用之外')
  expect(knownActorLabel('main_agent', t)).toBe('通用 Agent')
  expect(knownActorLabel('agent_42', t)).toBeNull()
})

test('只有因为重名加了序号才算换过名字', () => {
  expect(renamedOnConflict('合同.md', '合同_1.md')).toBe(true)
  expect(renamedOnConflict('合同.md', '合同.md')).toBe(false)
  expect(renamedOnConflict('a:b.md', 'a_b.md')).toBe(false)
  expect(renamedOnConflict('合同_1.md', '合同_1.md')).toBe(false)
})

describe('library.changed 事件', () => {
  let qc: QueryClient
  const invalidated = (key: readonly unknown[]) => qc.getQueryState(key)?.isInvalidated
  beforeEach(() => {
    vi.useFakeTimers()
    qc = new QueryClient()
    const Bridge = () => {
      useEventBridge()
      return null
    }
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    )
    render(<Bridge />, { wrapper })
  })
  afterEach(() => vi.useRealTimers())

  const emit = (data: unknown) =>
    act(() => onEvent.current({ event_type: 'library.changed', internal_id: null, data }))

  test('连着几个文件变动攒成一次，每个文件都刷到', () => {
    qc.setQueryData(['library', 'file', 'f:1'], {})
    qc.setQueryData(['library', 'file', 'f:2'], {})
    const spy = vi.spyOn(qc, 'invalidateQueries')
    emit({ file_id: 1, parent_path: 'my-docs' })
    emit({ file_id: 2, parent_path: 'my-docs', old_parent_path: 'agent-docs' })
    expect(spy).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(1000))
    expect(invalidated(['library', 'file', 'f:1'])).toBe(true)
    expect(invalidated(['library', 'file', 'f:2'])).toBe(true)
  })

  test('挂载变动没有 file_id：整个资料库刷新', () => {
    qc.setQueryData(['library', 'tree'], {})
    emit({ mount_id: 3 })
    act(() => void vi.advanceTimersByTime(1000))
    expect(invalidated(['library', 'tree'])).toBe(true)
  })
})

