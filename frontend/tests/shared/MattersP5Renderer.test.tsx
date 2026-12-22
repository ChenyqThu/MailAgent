// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import i18n from '@shared/i18n'
import type { Matter, MatterAttentionSignal } from '@shared/api/types/matter'
import { MatterAttentionBadge } from '@shared/components/layout/Sidebar'
import { MatterList } from '@shared/components/matters/MatterList'
import { DEFAULT_MATTER_LIST_QUERY } from '@shared/components/matters/matterListQuery'

await i18n.changeLanguage('zh-CN')
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const matter: Matter = {
  id: 1, public_id: 'MAT-0001', title: 'Launch', background: '', goal: '', matter_type: null, tags: [], status: 'active', health: 'on_track', priority: 'p1', owner_id: null, source: 'manual', due_at: null, waiting_context: null, next_attention_at: null, attention_reason: null, last_activity_at: null, latest_accepted_update_id: null, current_summary: 'Current', summary_at: 0, summary_by_kind: null, summary_by_id: null, version: 1, archived_at: null, archived_by_kind: null, archived_by_id: null, deleted_at: null, deleted_by_kind: null, deleted_by_id: null, purge_after: null, created_at: 1, updated_at: 1
}

const signal = (overrides: Partial<MatterAttentionSignal> = {}): MatterAttentionSignal => ({
  id: 11, matter_id: 1, kind: 'run_failed', state: 'open', severity: 'critical', why: '跟进运行失败', first_opened_at: 1, last_observed_at: 2, matter: { public_id: matter.public_id, title: matter.title, status: matter.status, health: matter.health, priority: matter.priority }, ...overrides
})

describe('P5 renderer surfaces', () => {
  test('Sidebar matter badge renders only for N > 0', () => {
    const view = render(<div><MatterAttentionBadge count={0}/><MatterAttentionBadge count={4}/></div>)
    expect(view.container.textContent).toBe('4')
  })

  test('MatterList keeps the compact row and omits tag and signal rows', () => {
    render(
      <MatterList
        matters={[{ ...matter, tags: ['launch'] }]}
        query={DEFAULT_MATTER_LIST_QUERY}
        onQueryChange={vi.fn()}
        scopeTotal={1}
        tags={[]}
        selectedId={null}
        attention={new Map([[matter.public_id, [signal()]]])}
        search=""
        onSearchChange={vi.fn()}
        onSelect={vi.fn()}
        onCreate={vi.fn()}
        onManageTags={vi.fn()}
      />
    )

    expect(screen.getByRole('button', { name: /Launch/ })).toBeTruthy()
    expect(screen.queryByText('#launch')).toBeNull()
    expect(screen.queryByText('跟进运行失败')).toBeNull()
  })
})
