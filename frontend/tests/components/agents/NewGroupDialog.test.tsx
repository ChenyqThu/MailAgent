// @vitest-environment happy-dom
//
// 新建群聊失败：后台服务给了人话原因（hint）就说这个原因，没有时用归类后的说法；原文只进「复制详情」。
// 第二步写群设置失败时，第一步建出来的会话要删掉。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const mockNewSession = vi.fn()
const mockDeleteSession = vi.fn()
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ chat: { newSession: mockNewSession, deleteSession: mockDeleteSession } })
}))

const mockSetGroupConfig = vi.fn()
vi.mock('@shared/api/groupSettings', () => ({
  setGroupConfig: (...args: unknown[]) => mockSetGroupConfig(...args)
}))

vi.mock('../../../src/shared/components/agents/AgentAvatar', () => ({
  AgentAvatar: () => <span />
}))

import i18n from '@shared/i18n'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import { NewGroupDialog } from '../../../src/shared/components/agents/groups/NewGroupDialog'

await i18n.changeLanguage('zh-CN')

function renderDialog(): void {
  render(
    <NewGroupDialog
      open
      onOpenChange={() => {}}
      candidates={[{ id: 'a1', title: '调研员', avatar: null, model: null }]}
      onCreated={() => {}}
      labsOn={false}
    />
  )
}

function pickAndCreate(topic?: string): void {
  fireEvent.click(screen.getByText('调研员'))
  if (topic !== undefined) {
    fireEvent.change(screen.getByPlaceholderText(i18n.t('groupChat.dialogTopicPlaceholder')), {
      target: { value: topic }
    })
  }
  fireEvent.click(screen.getByRole('button', { name: i18n.t('groupChat.create') }))
}

beforeEach(() => {
  __resetToastStore()
  mockNewSession.mockReset()
  mockDeleteSession.mockReset().mockResolvedValue(undefined)
  mockSetGroupConfig.mockReset()
})
afterEach(cleanup)

describe('NewGroupDialog 建群失败', () => {
  test('后台服务给了 hint：正文是这句话，带「复制详情」', async () => {
    mockNewSession.mockRejectedValue(
      Object.assign(new Error('members invalid'), {
        code: 'E_INVALID_ARG',
        httpStatus: 400,
        hint: '成员里有已删除的 Agent'
      })
    )
    renderDialog()
    pickAndCreate()
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const toast = useToastStore.getState().items[0]!
    expect(toast.title).toBe(i18n.t('groupChat.createFailed'))
    expect(toast.detail).toBe('成员里有已删除的 Agent')
    expect(toast.action?.label).toBe(i18n.t('common.copyDetails'))
  })

  test('没有 hint：用归类后的说法，不是「AI 服务出错了」', async () => {
    mockNewSession.mockRejectedValue(
      Object.assign(new Error('boom'), { code: 'E_INTERNAL', httpStatus: 500 })
    )
    renderDialog()
    pickAndCreate()
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const toast = useToastStore.getState().items[0]!
    expect(toast.detail).not.toBe(i18n.t('groupChat.gatewayError'))
    expect(toast.detail).not.toContain('boom')
    expect(toast.detail).toBeTruthy()
  })

  test('写群设置失败：删掉刚建的会话，提示带原因', async () => {
    mockNewSession.mockResolvedValue({ id: 42 })
    mockSetGroupConfig.mockRejectedValue(
      Object.assign(new Error('topic too long'), {
        code: 'E_INVALID_ARG',
        httpStatus: 400,
        hint: '用途太长'
      })
    )
    renderDialog()
    pickAndCreate('聊聊下周的发布')
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(mockDeleteSession).toHaveBeenCalledWith(42)
    expect(useToastStore.getState().items[0]!.detail).toBe('用途太长')
  })
})
