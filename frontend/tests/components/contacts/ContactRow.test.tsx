// @vitest-environment happy-dom
//
// 通讯录列表行：行上没有按钮，点行打开档案；右键是和档案页「更多操作」同一份菜单。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import type { ContactRowDto } from '@shared/api/types/contact'
import {
  ContactVirtualRow,
  type ContactRowActions,
  type ContactRowsProps
} from '@shared/components/contacts/ContactRow'

await i18n.changeLanguage('zh-CN')

const actions: ContactRowActions = {
  onOpen: vi.fn(),
  onSetKind: vi.fn(),
  onToggleSelf: vi.fn(),
  onToggleHidden: vi.fn(),
  onCompose: vi.fn(),
  onComposeCc: vi.fn(),
  onMerge: vi.fn()
}

function contact(overrides: Partial<ContactRowDto> = {}): ContactRowDto {
  return {
    id: 7,
    display_name: '张伟',
    formal_name: null,
    organization: 'Omada Networks',
    department: null,
    role_title: '架构师',
    function: null,
    seniority: null,
    kind: 'person',
    hidden_at: null,
    is_self: false,
    mail_count: 12,
    sent_to_count: 3,
    first_seen_at: null,
    last_seen_at: null,
    email_count: 1,
    primary_email: 'zhang@example.com',
    manager_contact_id: null,
    manager_display_name: null,
    profile_summary: null,
    profile_min: 50,
    profile_eligible: false,
    gender: null,
    ...overrides
  }
}

function renderRow(item: ContactRowDto) {
  const rowProps: ContactRowsProps = {
    rows: [{ type: 'contact', key: `c${item.id}`, item }],
    density: 'compact',
    selectedId: null,
    now: Date.now(),
    onToggleGroup: vi.fn(),
    ...actions
  }
  return render(
    <div data-testid="virtual-row-host">
      <ContactVirtualRow
        index={0}
        style={{}}
        ariaAttributes={{ 'aria-posinset': 1, 'aria-setsize': 1, role: 'listitem' }}
        {...rowProps}
      />
    </div>
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('通讯录行 · 行上没有操作控件', () => {
  test('行里没有按钮，也没有 portal 菜单', () => {
    renderRow(contact())

    expect(screen.queryByRole('button', { name: '更多操作' })).toBeNull()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.querySelector('[data-popmenu-portal="true"]')).toBeNull()
  })

  test('右键打开菜单，选一项就对这个人执行，不打开档案', () => {
    const { container } = renderRow(contact())
    const row = container.querySelector('[data-contact-id="7"]') as HTMLElement

    fireEvent.contextMenu(row)
    fireEvent.click(screen.getByRole('menuitem', { name: /^隐藏/ }))
    expect(actions.onToggleHidden).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }))
    expect(actions.onOpen).not.toHaveBeenCalled()
  })

  test('有上级才有「写邮件并抄送上级」', () => {
    const { container } = renderRow(contact())
    fireEvent.contextMenu(container.querySelector('[data-contact-id="7"]')!)
    expect(screen.queryByRole('menuitem', { name: '写邮件并抄送上级' })).toBeNull()

    cleanup()
    const withManager = renderRow(contact({ manager_contact_id: 3 }))
    fireEvent.contextMenu(withManager.container.querySelector('[data-contact-id="7"]')!)
    fireEvent.click(screen.getByRole('menuitem', { name: '写邮件并抄送上级' }))
    expect(actions.onComposeCc).toHaveBeenCalledTimes(1)
  })

  // 🔴 ⌘/Ctrl 点行原先是「进入多选」的显式入口之一 —— 多选整体删掉之后它必须与
  // 普通点击一样只打开人物页（留着旧分支 = 按住 ⌘ 点人什么也不发生）。
  test('⌘/Ctrl 点行也是打开人物页', () => {
    const { container } = renderRow(contact())
    const row = container.querySelector('[data-contact-id="7"]') as HTMLElement

    fireEvent.click(row, { metaKey: true })
    fireEvent.click(row, { ctrlKey: true })
    expect(actions.onOpen).toHaveBeenCalledTimes(2)
  })
})

test('列表行不显示性别', () => {
  renderRow(contact({ gender: 'male' }))
  expect(screen.queryByRole('img')).toBeNull()
})

describe('通讯录行 · 分组头', () => {
  function renderHeader(label: string): HTMLElement {
    render(
      <ContactVirtualRow
        index={0}
        style={{}}
        ariaAttributes={{ 'aria-posinset': 1, 'aria-setsize': 1, role: 'listitem' }}
        rows={[{ type: 'header', key: 'g', label, count: 3, collapsed: false }]}
        density="compact"
        selectedId={null}
        now={Date.now()}
        onToggleGroup={vi.fn()}
        {...actions}
      />
    )
    return screen.getByText(label)
  }

  test('组名原样显示，不用等宽大写小字', () => {
    for (const name of ['研发中心', 'Omada Networks']) {
      const label = renderHeader(name)
      expect(label.closest('button')!.className).toContain('text-aux')
      expect(label.className).not.toMatch(/font-mono|uppercase/)
      cleanup()
    }
  })
})
