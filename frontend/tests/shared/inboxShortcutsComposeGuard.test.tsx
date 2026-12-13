// @vitest-environment happy-dom
//
// 写信时，作用于背后邮件列表的单键不生效；只是翻看草稿（没改、焦点不在面板里）时 J/K 照常。

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { flag } = vi.hoisted(() => ({ flag: vi.fn(async () => ({ updated_ids: [2] })) }))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => ({ email: { flag } }) }))

import { useBatchSelectionShortcuts } from '@shared/hooks/useBatchSelectionShortcuts'
import { useEmailKeyboardNav } from '@shared/hooks/useEmailKeyboardNav'
import { useInboxActionShortcuts } from '@shared/hooks/useInboxActionShortcuts'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'
import { qk } from '@shared/lib/queryKeys'
import { useActiveEmail } from '@shared/state/active-email'
import { useBatch } from '@shared/state/batch'
import { registerDraftEditor, useComposeStore } from '@shared/state/compose'
import { useComposeNewStore } from '@shared/state/compose-new'
import { useCommandContext } from '@shared/state/command-context'

const IDS = [1, 2, 3]

beforeEach(() => {
  __resetShortcutBus()
  flag.mockClear()
  useComposeStore.getState().closeCompose()
  useComposeNewStore.setState({ open: false })
  useBatch.getState().exit()
  useActiveEmail.setState({ activeInternalId: 2, orderedIds: IDS, visibleIds: IDS })
  const client = new QueryClient()
  client.setQueryData(qk.email.detail(2), {
    internal_id: 2,
    mailbox: '收件箱',
    is_read: false,
    is_flagged: false
  })
  renderHook(
    () => {
      useEmailKeyboardNav(IDS, 2)
      useBatchSelectionShortcuts(IDS, 2)
      useInboxActionShortcuts()
    },
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      )
    }
  )
})
afterEach(cleanup)

function pressAll(): void {
  for (const key of ['s', 'u', 'e', 'x', 'j', 'k']) fireEvent.keyDown(document.body, { key })
  fireEvent.keyDown(document.body, { key: 'J', shiftKey: true })
}
async function expectUntouched(): Promise<void> {
  // 写请求是异步发出的。
  await new Promise((r) => setTimeout(r, 20))
  expect(flag).not.toHaveBeenCalled()
  expect(useBatch.getState().mode).toBe('off')
  expect(useActiveEmail.getState().activeInternalId).toBe(2)
}

test('没在写信：这些键有效', async () => {
  fireEvent.keyDown(document.body, { key: 's' })
  await waitFor(() => expect(flag).toHaveBeenCalledTimes(1))
  fireEvent.keyDown(document.body, { key: 'x' })
  expect(useBatch.getState().mode).not.toBe('off')
  fireEvent.keyDown(document.body, { key: 'j' })
  expect(useActiveEmail.getState()).toMatchObject({ activeInternalId: 3, walked: true })
})

test('回复开着：全部不生效', async () => {
  useComposeStore.getState().openCompose(2, 'reply')
  pressAll()
  await expectUntouched()
})

test('翻到一封有未写完回复的邮件：还没碰过时 J 接着翻，其余单键不生效；碰过之后 J 也停用', async () => {
  useComposeStore.getState().openCompose(2, 'reply', { passingBy: true })
  for (const key of ['s', 'u', 'e', 'x']) fireEvent.keyDown(document.body, { key })
  await expectUntouched()
  fireEvent.keyDown(document.body, { key: 'j' })
  expect(useActiveEmail.getState().activeInternalId).toBe(3)

  useComposeStore.setState({ passingBy: false })
  fireEvent.keyDown(document.body, { key: 'k' })
  expect(useActiveEmail.getState().activeInternalId).toBe(3)
})

test('写新邮件的浮窗开着：全部不生效', async () => {
  useComposeNewStore.getState().openCompose()
  pressAll()
  await expectUntouched()
})

test('草稿正在改：全部不生效；没改也没有焦点：J 照常翻页', async () => {
  let inUse = true
  const unregister = registerDraftEditor(() => inUse)
  pressAll()
  await expectUntouched()
  inUse = false
  fireEvent.keyDown(document.body, { key: 'j' })
  expect(useActiveEmail.getState().activeInternalId).toBe(3)
  unregister()
})

test('按住 X 不放：只勾选一次，不来回翻', () => {
  fireEvent.keyDown(document.body, { key: 'x' })
  fireEvent.keyDown(document.body, { key: 'x', repeat: true })
  expect(useBatch.getState().selectedIds).toEqual([2])
})

test('从 ⌘K 运行「选中或取消选中当前邮件」：焦点还在面板里也照样勾选', () => {
  const command = useCommandContext
    .getState()
    .registrations.flatMap((r) => r.commands)
    .find((c) => c.shortcut === 'toggleBatchSelect')
  expect(command).toBeDefined()
  // 面板先关、再执行命令，执行时焦点还停在面板的输入框里。
  const dialog = document.createElement('section')
  dialog.setAttribute('role', 'dialog')
  const input = document.createElement('input')
  dialog.appendChild(input)
  document.body.appendChild(dialog)
  input.focus()
  void command!.run()
  dialog.remove()
  expect(useBatch.getState().selectedIds).toEqual([2])
})
