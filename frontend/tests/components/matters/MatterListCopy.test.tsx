// @vitest-environment happy-dom
//
// 搜索框的「/」只在真能用 / 聚焦时显示（速览复用同一个清单但不接这个键）；清单里搜得到类型，
// 但行上不写它。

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

test('行上不写事项类型和编号', async () => {
  await i18n.changeLanguage('zh-CN')
  render(list([matter({ matter_type: '售前' })]))
  expect(screen.getByText('Alpha')).toBeTruthy()
  expect(screen.queryByText('售前')).toBeNull()
  expect(screen.queryByText('MAT-0001')).toBeNull()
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
