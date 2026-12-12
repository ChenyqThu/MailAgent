// @vitest-environment happy-dom
//
// 提案审阅的键盘操作，以及字段值怎么显示、怎么改。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import type { Matter, MatterUpdate } from '@shared/api/types/matter'
import { MatterUpdateReview } from '@shared/components/matters/MatterUpdateReview'

await i18n.changeLanguage('zh-CN')
afterEach(cleanup)

const matter: Matter = {
  id: 1,
  public_id: 'MAT-0001',
  title: 'Launch',
  background: '',
  goal: '',
  matter_type: null,
  tags: [],
  status: 'active',
  health: 'on_track',
  priority: 'p1',
  owner_id: null,
  source: 'desktop_ui',
  due_at: null,
  waiting_context: null,
  next_attention_at: null,
  attention_reason: null,
  last_activity_at: null,
  latest_accepted_update_id: null,
  current_summary: 'Old',
  summary_at: null,
  summary_by_kind: null,
  summary_by_id: null,
  version: 2,
  archived_at: null,
  archived_by_kind: null,
  archived_by_id: null,
  deleted_at: null,
  deleted_by_kind: null,
  deleted_by_id: null,
  purge_after: null,
  created_at: 1,
  updated_at: 1
}

const DUE = new Date(2026, 11, 20).getTime()
const update = {
  id: 9,
  matter_id: 1,
  review_status: 'pending',
  summary: 'New',
  created_at: 2,
  change_count: 2,
  is_stale: false,
  agent_run_id: 7,
  confidence: null,
  created_by_kind: 'agent',
  from_event_id: 1,
  to_event_id: 4,
  original_proposal: { open_questions: [] },
  reviewed_result: null,
  changes: [
    { id: 'due', kind: 'field', target: { field: 'due_at' }, before: null, after: DUE, sources: [] },
    {
      id: 'tags',
      kind: 'field',
      target: { field: 'tags' },
      before: [],
      after: ['采购'],
      sources: [{ resource_id: 5 }]
    }
  ]
} as unknown as MatterUpdate

function renderReview(overrides: Partial<MatterUpdate> = {}): {
  dialog: HTMLElement
  onClose: ReturnType<typeof vi.fn>
  onAccept: ReturnType<typeof vi.fn>
} {
  const onClose = vi.fn()
  const onAccept = vi.fn()
  render(
    <MatterUpdateReview
      matter={matter}
      update={{ ...update, ...overrides }}
      onClose={onClose}
      onAccept={onAccept}
      onReject={vi.fn()}
    />
  )
  return { dialog: screen.getByRole('dialog'), onClose, onAccept }
}

const editSummary = (): HTMLElement => {
  fireEvent.click(screen.getByRole('button', { name: '编辑后接受' }))
  const box = screen.getByDisplayValue('New')
  fireEvent.change(box, { target: { value: '改过的摘要' } })
  return box
}

describe('键盘', () => {
  test('没有改动时 Esc 关闭', () => {
    const { dialog, onClose } = renderReview()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('点过弹窗里的文字或遮罩之后 Esc 仍能关闭', () => {
    const { dialog, onClose } = renderReview()
    // 浏览器把焦点给最近的可聚焦祖先，没有就回到 body。
    const landing = dialog.closest<HTMLElement>('[tabindex="-1"]')
    ;(document.activeElement as HTMLElement).blur()
    landing?.focus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('有没提交的编辑时 Esc 不关闭，焦点到接受按钮，编辑还在', () => {
    const { onClose } = renderReview()
    const box = editSummary()
    box.focus()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(document.activeElement?.textContent).toContain('全部接受')
    expect(screen.getByDisplayValue('改过的摘要')).toBeTruthy()
  })

  test('⌘↩ 接受；输入法组词中和写拒绝原因时不算', () => {
    const { onAccept } = renderReview()
    const box = editSummary()
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true, isComposing: true })
    expect(onAccept).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true })
    expect(onAccept).toHaveBeenCalledWith({
      selectedIds: ['due', 'tags'],
      editedSummary: '改过的摘要',
      editedChanges: []
    })

    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    const reason = document.querySelector('[data-reject-box] textarea')!
    fireEvent.keyDown(reason, { key: 'Enter', metaKey: true })
    expect(onAccept).toHaveBeenCalledTimes(1)
  })

  test('提案失效后 ⌘↩ 不接受', () => {
    const { dialog, onAccept } = renderReview({ is_stale: true })
    fireEvent.keyDown(dialog, { key: 'Enter', metaKey: true })
    expect(onAccept).not.toHaveBeenCalled()
  })
})

describe('显示', () => {
  test('不露出字段名、毫秒时间戳、运行编号；没有置信度时不显示 0%', () => {
    const { dialog } = renderReview()
    for (const raw of ['due_at', String(DUE), '#7', '#5', '置信']) {
      expect(dialog.textContent).not.toContain(raw)
    }
    expect(dialog.textContent).toContain('采购')
  })

  test('改截止时间提交的仍是毫秒数', () => {
    const { dialog, onAccept } = renderReview()
    fireEvent.click(screen.getByRole('button', { name: '编辑后接受' }))
    fireEvent.click(screen.getByRole('button', { name: /^截止/ }))
    const next = new Date(2026, 11, 22).getTime()
    fireEvent.click(document.querySelector(`[data-day="${next}"]`)!)
    fireEvent.keyDown(dialog, { key: 'Enter', metaKey: true })
    expect(onAccept.mock.calls[0]![0].editedChanges).toEqual([
      { change_id: 'due', after: next, text: undefined }
    ])
  })
})

describe('逐项变化的勾选框', () => {
  test('每个勾选框都有名字，说清采纳的是哪一项', () => {
    renderReview({
      changes: [
        ...update.changes,
        { id: 'act', kind: 'action', text: '约法务过一遍合同', sources: [] }
      ]
    } as Partial<MatterUpdate>)
    const names = screen.getAllByRole('checkbox').map((box) => box.getAttribute('aria-label'))
    expect(names).toEqual([
      i18n.t('matters.review.adoptChange', { name: i18n.t('matters.eventField.due_at') }),
      i18n.t('matters.review.adoptChange', { name: i18n.t('matters.eventField.tags') }),
      i18n.t('matters.review.adoptChange', { name: '约法务过一遍合同' })
    ])
  })
})
