// @vitest-environment happy-dom
//
// 资料库草稿的本地持久化：应用崩溃或重启后，没保存的 Markdown 还在。

import { beforeEach, expect, test, vi } from 'vitest'

beforeEach(() => {
  window.localStorage.clear()
  vi.resetModules()
})

const load = () => import('@shared/state/library-drafts')

test('写入后重新加载模块（等同重启）：草稿原样恢复', async () => {
  const draft = { text: '# 没保存的', note: '改了开头', baseHash: 'h1' }
  const first = await load()
  first.useLibraryDrafts.getState().set(3, draft)
  first.flushLibraryDrafts()

  vi.resetModules()
  const second = await load()
  expect(second.useLibraryDrafts.getState().drafts).toEqual({ 3: draft })
})

test('清掉之后重启不会再冒出来', async () => {
  const first = await load()
  first.useLibraryDrafts.getState().set(3, { text: 'x', note: '', baseHash: 'h1' })
  first.flushLibraryDrafts()
  first.useLibraryDrafts.getState().clear(3)

  vi.resetModules()
  expect((await load()).useLibraryDrafts.getState().drafts).toEqual({})
})

test('存的内容坏了就跳过，不影响别的草稿', async () => {
  window.localStorage.setItem('mailagent.library.draft.v1.1', '{oops')
  window.localStorage.setItem(
    'mailagent.library.draft.v1.2',
    JSON.stringify({ text: 'ok', note: '', baseHash: null })
  )
  expect(Object.keys((await load()).useLibraryDrafts.getState().drafts)).toEqual(['2'])
})

test('localStorage 写不进去时，本次运行内草稿仍在', async () => {
  const { useLibraryDrafts, flushLibraryDrafts } = await load()
  const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('QuotaExceededError')
  })
  useLibraryDrafts.getState().set(3, { text: 'x', note: '', baseHash: null })
  expect(() => flushLibraryDrafts()).not.toThrow()
  expect(useLibraryDrafts.getState().drafts[3]?.text).toBe('x')
  setItem.mockRestore()
})
