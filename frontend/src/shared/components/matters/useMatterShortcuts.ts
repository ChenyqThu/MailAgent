// 事项页的单键快捷键。弹窗、抽屉、菜单或写新邮件浮窗盖在上面时全部让位。

import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { isEditableTarget, isInsideOverlay } from '@shared/hooks/useShortcut'
import { useComposeNewStore } from '@shared/state/compose-new'

import { decisionOwnsKey } from './assistant/decisionRegion'
import { moveTaskFocus } from './detail/taskFocus'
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
export function adjacentMatterId<T extends string | number>(
  ids: readonly T[],
  selectedId: T | null,
  offset: -1 | 1,
  lastSeen: readonly T[]
): T | null {
  const index = selectedId === null ? -1 : ids.indexOf(selectedId)
  if (index >= 0) return ids[index + offset] ?? null
  const seenAt = selectedId === null ? -1 : lastSeen.indexOf(selectedId)
  if (seenAt < 0) return ids[0] ?? null
  const alive = new Set(ids)
  const ahead = offset === 1 ? lastSeen.slice(seenAt + 1) : lastSeen.slice(0, seenAt).reverse()
  return ahead.find((id) => alive.has(id)) ?? null
}

function run(event: KeyboardEvent, action: () => void): boolean {
  // 任务里的决定区同键（J、K、S）：焦点在决定区里时归决定区
  if (matterKeysYield(event.target) || decisionOwnsKey(event)) return false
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
  // 焦点在任务列表里时在任务之间移动，否则换事项。
  const move = (offset: -1 | 1) => (): void => {
    if (!moveTaskFocus(offset)) onNavigate(offset)
  }
  useKeymapShortcut('mattersNavDown', (event) => run(event, move(1)), { enabled })
  useKeymapShortcut('mattersNavUp', (event) => run(event, move(-1)), { enabled })
  useKeymapShortcut('mattersNew', (event) => run(event, onCreate), { enabled })
  useKeymapShortcut('mattersSearch', (event) => run(event, onSearch), { enabled })
}

interface MatterDetailShortcutOpts {
  /** 详情显示的就是当前选中的事项。 */
  enabled: boolean
  /** 没归档也没进回收站。 */
  live: boolean
  hasProposal: boolean
  /** 收集箱：只有加任务和审阅，没有状态、进展、归档 */
  tasksOnly?: boolean
  /** 还没进废纸篓（已归档的也能移进去）。 */
  trashable: boolean
  onStatus(): void
  onProgress(): void
  onAddItem(): void
  onReview(): void
  onArchive(): void
  onTrash(): void
}

/** 针对正在看的这条事项的单键。 */
export function useMatterDetailShortcuts({
  enabled,
  live,
  hasProposal,
  tasksOnly = false,
  onStatus,
  onProgress,
  onAddItem,
  onReview,
  trashable,
  onArchive,
  onTrash
}: MatterDetailShortcutOpts): void {
  const write = { enabled: enabled && live }
  const matterWrite = { enabled: enabled && live && !tasksOnly }
  useKeymapShortcut('mattersStatus', (event) => run(event, onStatus), {
    enabled: enabled && !tasksOnly
  })
  useKeymapShortcut('mattersProgress', (event) => run(event, onProgress), matterWrite)
  useKeymapShortcut('mattersAddItem', (event) => run(event, onAddItem), write)
  useKeymapShortcut('mattersReview', (event) => run(event, onReview), {
    enabled: enabled && hasProposal
  })
  // 带修饰键的组合在输入框里也会派发过来；⌘⌫ 在输入框里是删到行首，留给输入框。按住不放的
  // 连发不算：做完选中会换到下一条，连发会一路处理下去。
  const leave = (event: KeyboardEvent, action: () => void): boolean =>
    !event.repeat && !isEditableTarget(event.target) && run(event, action)
  useKeymapShortcut('mattersArchive', (event) => leave(event, onArchive), matterWrite)
  useKeymapShortcut('mattersTrash', (event) => leave(event, onTrash), {
    enabled: enabled && trashable && !tasksOnly
  })
}
