// 事项页的单键快捷键。弹窗、抽屉、菜单或写新邮件浮窗盖在上面时全部让位。

import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { isInsideOverlay } from '@shared/hooks/useShortcut'
import { useComposeNewStore } from '@shared/state/compose-new'

import { useMatterWorkspace } from './matterWorkspaceStore'

// 不含 [role="dialog"]：停靠在右侧的助手对话也是这个角色，常开着。焦点在它里面时由
// isInsideOverlay 挡住。
const OPEN_OVERLAY = '[aria-modal="true"], [role="menu"], [role="listbox"]'

/** 事项页的单键现在要不要让位。 */
export function matterKeysYield(target: EventTarget | null): boolean {
  return (
    useMatterWorkspace.getState().dialog !== null ||
    document.querySelector(OPEN_OVERLAY) !== null ||
    // 不用 isComposerActive()：邮件页写了一半的回复离开后仍算「打开」，这里的键会一直失效。
    useComposeNewStore.getState().open ||
    isInsideOverlay(target)
  )
}

/** `selectedId` 的上一条 / 下一条，到头返回 null。它不在当前清单里时，从它上次的位置接着走。 */
export function adjacentMatterId(
  ids: readonly string[],
  selectedId: string | null,
  offset: -1 | 1,
  lastSeen: readonly string[]
): string | null {
  const index = selectedId === null ? -1 : ids.indexOf(selectedId)
  if (index >= 0) return ids[index + offset] ?? null
  const seenAt = selectedId === null ? -1 : lastSeen.indexOf(selectedId)
  if (seenAt < 0) return ids[0] ?? null
  const alive = new Set(ids)
  const ahead = offset === 1 ? lastSeen.slice(seenAt + 1) : lastSeen.slice(0, seenAt).reverse()
  return ahead.find((id) => alive.has(id)) ?? null
}

function run(event: KeyboardEvent, action: () => void): boolean {
  if (matterKeysYield(event.target)) return false
  event.preventDefault()
  action()
  return true
}

interface MatterShortcutOpts {
  enabled: boolean
  onNavigate(offset: -1 | 1): void
  onCreate(): void
  onSearch(): void
}

export function useMatterShortcuts({
  enabled,
  onNavigate,
  onCreate,
  onSearch
}: MatterShortcutOpts): void {
  useKeymapShortcut('mattersNavDown', (event) => run(event, () => onNavigate(1)), { enabled })
  useKeymapShortcut('mattersNavUp', (event) => run(event, () => onNavigate(-1)), { enabled })
  useKeymapShortcut('mattersNew', (event) => run(event, onCreate), { enabled })
  useKeymapShortcut('mattersSearch', (event) => run(event, onSearch), { enabled })
}

interface MatterDetailShortcutOpts {
  /** 详情显示的就是当前选中的事项。 */
  enabled: boolean
  /** 没归档也没进回收站。 */
  live: boolean
  hasProposal: boolean
  onStatus(): void
  onProgress(): void
  onAddItem(): void
  onReview(): void
}

/** 针对正在看的这条事项的单键。 */
export function useMatterDetailShortcuts({
  enabled,
  live,
  hasProposal,
  onStatus,
  onProgress,
  onAddItem,
  onReview
}: MatterDetailShortcutOpts): void {
  const write = { enabled: enabled && live }
  useKeymapShortcut('mattersStatus', (event) => run(event, onStatus), { enabled })
  useKeymapShortcut('mattersProgress', (event) => run(event, onProgress), write)
  useKeymapShortcut('mattersAddItem', (event) => run(event, onAddItem), write)
  useKeymapShortcut('mattersReview', (event) => run(event, onReview), {
    enabled: enabled && hasProposal
  })
}
