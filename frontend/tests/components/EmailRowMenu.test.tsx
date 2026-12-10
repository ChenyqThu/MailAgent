// @vitest-environment happy-dom
//
// 邮件行的右键菜单，以及焦点在行内按钮上时按键不再打开邮件。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api, backend } = vi.hoisted(() => ({
  backend: { kind: 'davmail' },
  api: {
    email: {
      flag: vi.fn(async (id: number) => ({ updated_ids: [id] })),
      archive: vi.fn(async () => ({})),
      pin: vi.fn(async () => ({}))
    }
  }
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))
vi.mock('@shared/hooks/useMailBackendKind', () => ({ useMailBackendKind: () => backend.kind }))

import i18n from '@shared/i18n'
import { EmailRow } from '@shared/components/email/EmailRow'
import { useBatch } from '@shared/state/batch'
import type { EnrichedEmailMeta } from '@shared/api/types'

await i18n.changeLanguage('zh-CN')

const onSelect = vi.fn()
function renderRow(over: Partial<EnrichedEmailMeta> = {}): HTMLElement {
  const email = {
    internal_id: 101,
    message_id: '<m@x>',
    thread_id: 't',
    subject: 's',
    sender: 'a@x.com',
    sender_name: 'A',
    date_received: '2026-05-15T09:00:00+08:00',
    mailbox: '收件箱',
    is_read: true,
    is_flagged: false,
    sync_status: 'synced',
    snippet: '',
    attach_count: 0,
    is_important: false,
    processing_status: null,
    ...over
  } as EnrichedEmailMeta
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <EmailRow email={email} selected={false} onSelect={onSelect} />
    </QueryClientProvider>
  )
  return container.querySelector('article') as HTMLElement
}
/** 打开右键菜单，返回各项的文字（去掉末尾的按键）。 */
function openMenu(row: HTMLElement): string[] {
  fireEvent.contextMenu(row)
  return screen.getAllByRole('menuitem').map((el) => el.textContent ?? '')
}

beforeEach(() => {
  vi.clearAllMocks()
  backend.kind = 'davmail'
})
afterEach(() => {
  cleanup()
  useBatch.getState().exit()
})

describe('右键菜单', () => {
  test('列出这一行能做的事，并带上按键', () => {
    const labels = openMenu(renderRow())
    expect(labels).toHaveLength(7)
    expect(labels[0]).toMatch(/^标为未读.*U$/)
    expect(labels[1]).toMatch(/^标旗.*S$/)
    expect(labels[2]).toMatch(/^标记完成.*E$/)
    expect(labels[3]).toBe('置顶')
    expect(labels[4]).toMatch(/^归档/)
  })

  test('作用于被点的那一行', async () => {
    openMenu(renderRow())
    await act(async () => void fireEvent.click(screen.getByRole('menuitem', { name: /标为未读/ })))
    expect(api.email.flag).toHaveBeenCalledWith(101, { isRead: false })
  })

  test('加入批量选择：进入批量模式并勾上', () => {
    openMenu(renderRow())
    fireEvent.click(screen.getByRole('menuitem', { name: /加入批量选择/ }))
    expect(useBatch.getState().mode).toBe('on')
    expect(useBatch.getState().selectedIds).toEqual([101])
  })

  test('已标旗：不重复列「标记完成」；邮件源为 Mail.app：没有归档；草稿只剩打开和批量', () => {
    expect(
      openMenu(renderRow({ is_flagged: true })).filter((l) => l.includes('标记完成'))
    ).toHaveLength(1)
    cleanup()
    backend.kind = 'applescript'
    expect(openMenu(renderRow()).some((l) => l.startsWith('归档'))).toBe(false)
    cleanup()
    expect(openMenu(renderRow({ mailbox: '草稿箱' }))).toHaveLength(2)
  })
})

describe('行上的回车和空格', () => {
  test('焦点在行内按钮上：不打开邮件；在行上才打开', () => {
    const row = renderRow()
    fireEvent.keyDown(row.querySelector('.ricon-pin') as HTMLElement, { key: 'Enter' })
    fireEvent.keyDown(row.querySelector('.ricon-pin') as HTMLElement, { key: ' ' })
    expect(onSelect).not.toHaveBeenCalled()
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledTimes(1)
  })
})
