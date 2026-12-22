import type { MatterTask } from '@shared/api/matters'
import type { MatterItemDispatch } from '@shared/api/types/matter'
import type { LaterSuggestionDto } from '@shared/types/openapi.gen'

export const NOW = Date.now()
const DAY = 86_400_000

export function dispatch(patch: Partial<MatterItemDispatch> = {}): MatterItemDispatch {
  return {
    id: 5,
    matter_id: 42,
    item_id: 7,
    state: 'running',
    update_id: null,
    question: null,
    answers: [],
    error: null,
    created_at: NOW,
    updated_at: NOW,
    ended_at: null,
    ...patch
  } as MatterItemDispatch
}

export function task(patch: Partial<MatterTask> = {}): MatterTask {
  return {
    id: 7,
    matter_id: 42,
    kind: 'action',
    title: '整理报价',
    description: null,
    position: 0,
    status: 'open',
    priority: null,
    owner_kind: 'user',
    owner_id: null,
    waiting_on_stakeholder_id: null,
    due_at: null,
    completed_at: null,
    checklist: [],
    exec_profile: null,
    found_by: null,
    source_resource_id: null,
    source_locator: null,
    created_at: NOW - DAY,
    updated_at: NOW - DAY,
    deleted_at: null,
    matter_public_id: 'MAT-0042',
    matter_title: '供应商续签',
    matter_builtin: null,
    latest_dispatch: null,
    blocked: false,
    source_kind: 'email',
    waiting_on_name: null,
    waiting_since: null,
    ...patch
  } as MatterTask
}

export function later(patch: Partial<LaterSuggestionDto> = {}): LaterSuggestionDto {
  return {
    id: 31,
    kind: 'task',
    state: 'later',
    found_by: 'triage',
    matter_public_id: 'MAT-0042',
    matter_title: '供应商续签',
    matter_builtin: null,
    title: '翻译发布说明',
    why: '海外客户也要看',
    next_step: null,
    new_matter_title: null,
    urgency: 'later',
    proposed_owner: 'agent',
    source_kind: 'teams',
    later_until_ms: NOW + 2 * DAY,
    started_owner: null,
    started_item_id: null,
    started_matter_public_id: null,
    started_dispatch_id: null,
    resolved_at_ms: null,
    created_at_ms: NOW - DAY,
    updated_at_ms: NOW - DAY,
    ...patch
  }
}
