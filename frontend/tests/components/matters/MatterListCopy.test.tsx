// @vitest-environment happy-dom
//
// 清单的两处文案：搜索框的「/」只在真能用 / 聚焦时显示（速览复用同一个清单但不接这个键）；
// 内置事项类型按界面语言显示，自定义类型原样显示。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import type { Matter } from '@shared/api/types/matter'
import i18n from '@shared/i18n'
import { MatterList } from '@shared/components/matters/MatterList'
import { DEFAULT_MATTER_LIST_QUERY } from '@shared/components/matters/matterListQuery'
import { resetMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'

beforeEach(() => resetMatterWorkspace())
afterEach(async () => {
  cleanup()
  await i18n.changeLanguage('zh-CN')
})

function list(
  matters: Matter[],
  searchInputRef?: React.RefObject<HTMLInputElement | null>
): React.ReactElement {
  return (
    <MatterList
      matters={matters}
      query={{ ...DEFAULT_MATTER_LIST_QUERY, group: 'none' }}
      onQueryChange={vi.fn()}
      scopeTotal={matters.length}
      tags={[]}
      selectedId={null}
      search=""
      onSearchChange={vi.fn()}
      onSelect={vi.fn()}
      onCreate={vi.fn()}
      onManageTags={vi.fn()}
      searchInputRef={searchInputRef}
    />
  )
}

describe('MatterList 搜索框的键位提示', () => {
  test('速览不传 searchInputRef：不显示「/」', async () => {
    await i18n.changeLanguage('zh-CN')
    const view = render(list([matter()]))
    expect(view.container.querySelector('kbd')).toBeNull()
  })

  test('工作台传了 searchInputRef：显示「/」', async () => {
    await i18n.changeLanguage('zh-CN')
    const view = render(list([matter()], { current: null }))
    expect(view.container.querySelector('kbd')?.textContent).toBe('/')
  })
})

describe('MatterList 事项类型', () => {
  test('英文界面：内置类型显示英文，自定义类型原样', async () => {
    await i18n.changeLanguage('en-US')
    render(
      list([
        matter({ matter_type: '售前' }),
        matter({ id: 2, public_id: 'MAT-0002', title: 'Beta', matter_type: '渠道合作' })
      ])
    )
    expect(screen.getByText('Presales')).toBeTruthy()
    expect(screen.queryByText('售前')).toBeNull()
    expect(screen.getByText('渠道合作')).toBeTruthy()
  })
})

function matter(overrides: Partial<Matter> = {}): Matter {
  return {
    id: 1,
    public_id: 'MAT-0001',
    title: 'Alpha',
    background: '',
    goal: '',
    matter_type: null,
    tags: [],
    status: 'active',
    health: 'unknown',
    priority: 'p1',
    owner_id: null,
    source: 'manual',
    due_at: null,
    waiting_context: null,
    next_attention_at: null,
    attention_reason: null,
    last_activity_at: null,
    latest_accepted_update_id: null,
    current_summary: null,
    summary_at: null,
    summary_by_kind: null,
    summary_by_id: null,
    version: 1,
    archived_at: null,
    archived_by_kind: null,
    archived_by_id: null,
    deleted_at: null,
    deleted_by_kind: null,
    deleted_by_id: null,
    purge_after: null,
    created_at: 1,
    updated_at: 1,
    ...overrides
  }
}
