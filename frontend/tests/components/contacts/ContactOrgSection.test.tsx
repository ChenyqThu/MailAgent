// @vitest-environment happy-dom
//
// WP5 —— 组织关系区：上级卡渲染 / 解除（只存一侧：manager 解除写自己那行、
// 下级解除写对方那行）/ 点击跳人物页 / 「写邮件并抄送上级」预填（收件人=TA、
// 抄送=TA 的上级）/ 空态（未设上级虚线引导 + noReports）/ auto 标记结构位 /
// peers 空整块不渲染。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'

const { mockSetManager, mockInvalidate } = vi.hoisted(() => ({
  mockSetManager: vi.fn(),
  mockInvalidate: vi.fn()
}))

vi.mock('@shared/components/contacts/hooks', () => ({
  useContactsApi: () => ({ setManager: mockSetManager }),
  useContactList: () => ({
    data: {
      items: [
        {
          id: 20,
          display_name: 'Nina',
          primary_email: 'nina@x.com',
          kind: 'person',
          hidden_at: null,
          mail_count: 3,
          sent_to_count: 1
        }
      ],
      total: 1
    },
    isPending: false
  }),
  useInvalidateContact: () => mockInvalidate
}))

import i18n from '@shared/i18n'
import type { ContactDetailDto, ContactRelPersonDto } from '@shared/api/types/contact'
import { ContactOrgSection } from '@shared/components/contacts/ContactOrgSection'
import { useContactNavigation } from '@shared/components/contacts/navigation'
import { useComposeNewStore } from '@shared/state/compose-new'
import { useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

function relPerson(id: number, name: string, email: string): ContactRelPersonDto {
  return {
    id,
    display_name: name,
    formal_name: null,
    organization: 'ACME',
    role_title: null,
    kind: 'person',
    mail_count: 5,
    primary_email: email
  }
}

function detailOf(overrides: Partial<ContactDetailDto> = {}): ContactDetailDto {
  return {
    id: 1,
    display_name: 'Alice',
    formal_name: null,
    organization: 'ACME',
    department: null,
    role_title: null,
    function: null,
    seniority: null,
    gender: null,
    kind: 'person',
    kind_locked_at: null,
    is_self: false,
    hidden_at: null,
    merged_into: null,
    notes: null,
    phone: null,
    contact_info: {},
    name_variants: [],
    identity_locks: {},
    mail_count: 20,
    sent_to_count: 5,
    first_seen_at: null,
    last_seen_at: null,
    created_at: 1,
    updated_at: 1,
    emails: [
      {
        address: 'alice@x.com',
        is_primary: true,
        former_at: null,
        mail_count: 20,
        first_seen_at: null,
        last_seen_at: null
      }
    ],
    manager: null,
    manager_src: null,
    reports: [],
    peers: [],
    // 本闸不关心画像，但 `profile` 是必填投影（不是 nullable）—— 给一份「未开启」的空投影，
    // 而不是 null：后者与后端契约不符，只是以前没被 typecheck 看见。
    profile: {
      profile_updated_at: null,
      profile_mail_count: 0,
      profile_model: null,
      profile_status: null,
      profile_attempted_at: null,
      profile_error: null,
      attempted_mail_count: null,
      status: 'unconfigured',
      profile_min: 50,
      eligible: false,
      needed_mail_count: 50,
      suggestions: [],
      document: null,
      profile_json: null
    },
    ...overrides
  }
}

function renderSection(detail: ContactDetailDto) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(
    <QueryClientProvider client={qc}>
      <ContactOrgSection detail={detail} />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mockSetManager.mockResolvedValue({ ...detailOf(), previous_manager: null })
  useToastStore.setState({ items: [] })
  mockInvalidate.mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
  useComposeNewStore.setState({ open: false, prefillTo: null, prefillCc: null })
  useContactNavigation.setState({ targetContactId: null })
})

describe('ContactOrgSection', () => {
  test('未设上级：虚线引导 + 分区头无「写邮件并抄送上级」；无下级：noReports', () => {
    renderSection(detailOf())
    expect(screen.getByText('未设上级 · 指定后可以一键抄送，列表也能按汇报线分组')).toBeTruthy()
    expect(screen.getByText('还没有人把 TA 设为上级')).toBeTruthy()
    expect(screen.queryByText('写邮件并抄送上级')).toBeNull()
    // peers 空 → 整块不渲染
    expect(screen.queryByText('同组织同事（自动归类，不是手工关系）')).toBeNull()
  })

  test('上级卡渲染 + hover 解除写自己那行 (id, null)', async () => {
    renderSection(detailOf({ manager: relPerson(9, 'Boss', 'boss@x.com'), manager_src: 'manual' }))
    expect(screen.getByText('Boss')).toBeTruthy()
    // manual 来源不出现 AI 标记（auto 结构位另测）
    expect(screen.queryByText('从邮件推断')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '解除关系' }))
    await waitFor(() => expect(mockSetManager).toHaveBeenCalledWith(1, null))
  })

  test('manager_src=auto → 「从邮件推断」标记结构位可感知', () => {
    renderSection(detailOf({ manager: relPerson(9, 'Boss', 'boss@x.com'), manager_src: 'auto' }))
    expect(screen.getByText('从邮件推断')).toBeTruthy()
  })

  test('下级解除写对方那行 (report.id, null)', async () => {
    renderSection(
      detailOf({
        manager: relPerson(9, 'Boss', 'boss@x.com'),
        manager_src: 'manual',
        reports: [relPerson(7, 'Rex', 'rex@x.com')]
      })
    )
    const unlinks = screen.getAllByRole('button', { name: '解除关系' })
    expect(unlinks).toHaveLength(2)
    fireEvent.click(unlinks[1]!)
    await waitFor(() => expect(mockSetManager).toHaveBeenCalledWith(7, null))
  })

  test('解除上级后点「撤销」：按后端给的旧上级和来源原样写回', async () => {
    mockSetManager.mockResolvedValueOnce({
      ...detailOf(),
      previous_manager: { id: 9, display_name: 'Boss', primary_email: 'boss@x.com', src: 'auto' }
    })
    renderSection(detailOf({ manager: relPerson(9, 'Boss', 'boss@x.com'), manager_src: 'auto' }))
    fireEvent.click(screen.getByRole('button', { name: '解除关系' }))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const toast = useToastStore.getState().items[0]!
    expect(toast.title).toBe('已解除「Alice」与上级「Boss」的关系')
    expect(mockInvalidate.mock.calls.map(([id]) => id)).toEqual([1, 9])

    toast.action!.onClick()
    await waitFor(() => expect(mockSetManager).toHaveBeenLastCalledWith(1, 9, 'auto'))
  })

  test('「添加下级」顶替了对方原来的上级：点名说出来，撤销还给原上级', async () => {
    mockSetManager.mockResolvedValueOnce({
      ...detailOf(),
      previous_manager: { id: 9, display_name: 'Boss', primary_email: null, src: 'manual' }
    })
    renderSection(detailOf())
    fireEvent.click(screen.getByRole('button', { name: '添加下级' }))
    fireEvent.click(await screen.findByText('Nina'))
    await waitFor(() => expect(mockSetManager).toHaveBeenCalledWith(20, 1))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const toast = useToastStore.getState().items[0]!
    expect(toast.title).toBe('「Nina」的上级已从「Boss」改为「Alice」')

    toast.action!.onClick()
    await waitFor(() => expect(mockSetManager).toHaveBeenLastCalledWith(20, 9, 'manual'))
    expect(new Set(mockInvalidate.mock.calls.map(([id]) => id))).toEqual(new Set([20, 9, 1]))
  })

  test('保存失败：提示失败，不给撤销', async () => {
    mockSetManager.mockRejectedValueOnce(new Error('boom'))
    renderSection(detailOf({ manager: relPerson(9, 'Boss', 'boss@x.com'), manager_src: 'manual' }))
    fireEvent.click(screen.getByRole('button', { name: '解除关系' }))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const toast = useToastStore.getState().items[0]!
    expect(toast.variant).toBe('error')
    expect(toast.action?.kind).toBeUndefined()
  })

  test('解除上级、添加下级：请求还没返回，档案里就已经改好；失败退回', async () => {
    let fail!: (err: Error) => void
    mockSetManager.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)))
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(
      ['contacts', 'detail', 1],
      detailOf({ manager: relPerson(9, 'Boss', 'boss@x.com'), manager_src: 'manual' })
    )
    function Live(): React.ReactElement | null {
      const { data } = useQuery<ContactDetailDto>({
        queryKey: ['contacts', 'detail', 1],
        queryFn: () => new Promise(() => {}),
        staleTime: Infinity
      })
      return data ? <ContactOrgSection detail={data} /> : null
    }
    render(
      <QueryClientProvider client={qc}>
        <Live />
      </QueryClientProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: '解除关系' }))
    await waitFor(() => expect(screen.queryByText('Boss')).toBeNull())
    fail(new Error('boom'))
    await waitFor(() => expect(screen.getByText('Boss')).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: '添加下级' }))
    fireEvent.click(await screen.findByText('Nina'))
    await waitFor(() => expect(mockSetManager).toHaveBeenLastCalledWith(20, 1))
    await waitFor(() => expect(screen.getByText('Nina')).toBeTruthy())
    expect(screen.queryByText('还没有人把 TA 设为上级')).toBeNull()
  })

  test('点击上级卡 → 人物页直达通道（useContactNavigation）', () => {
    renderSection(detailOf({ manager: relPerson(9, 'Boss', 'boss@x.com'), manager_src: 'manual' }))
    fireEvent.click(screen.getByText('Boss'))
    expect(useContactNavigation.getState().targetContactId).toBe(9)
  })

  test('「写邮件并抄送上级」→ 收件人=TA、抄送=上级主邮箱', () => {
    renderSection(detailOf({ manager: relPerson(9, 'Boss', 'boss@x.com'), manager_src: 'manual' }))
    fireEvent.click(screen.getByText('写邮件并抄送上级'))
    const state = useComposeNewStore.getState()
    expect(state.open).toBe(true)
    expect(state.prefillTo).toBe('alice@x.com')
    expect(state.prefillCc).toEqual(['boss@x.com'])
  })

  test('peers 非空才渲染整块，点击 pill 跳人物页', () => {
    renderSection(detailOf({ peers: [relPerson(5, 'Pat', 'pat@x.com')] }))
    expect(screen.getByText(i18n.t('contacts.org.peersLabel'))).toBeTruthy()
    fireEvent.click(screen.getByText('Pat'))
    expect(useContactNavigation.getState().targetContactId).toBe(5)
  })
})
