// 事项页的单键快捷键。弹窗、抽屉、菜单或写新邮件浮窗盖在上面时全部让位。

import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { isEditableTarget, isInsideOverlay } from '@shared/hooks/useShortcut'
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
  onStatus,
  onProgress,
  onAddItem,
  onReview,
  trashable,
  onArchive,
  onTrash
}: MatterDetailShortcutOpts): void {
  const write = { enabled: enabled && live }
  useKeymapShortcut('mattersStatus', (event) => run(event, onStatus), { enabled })
  useKeymapShortcut('mattersProgress', (event) => run(event, onProgress), write)
  useKeymapShortcut('mattersAddItem', (event) => run(event, onAddItem), write)
  useKeymapShortcut('mattersReview', (event) => run(event, onReview), {
    enabled: enabled && hasProposal
  })
  // 带修饰键的组合在输入框里也会派发过来；⌘⌫ 在输入框里是删到行首，留给输入框。按住不放的
  // 连发不算：做完选中会换到下一条，连发会一路处理下去。
  const leave = (event: KeyboardEvent, action: () => void): boolean =>
    !event.repeat && !isEditableTarget(event.target) && run(event, action)
  useKeymapShortcut('mattersArchive', (event) => leave(event, onArchive), write)
  useKeymapShortcut('mattersTrash', (event) => leave(event, onTrash), {
    enabled: enabled && trashable
  })
}

export type SignalAction = 'resolved' | 'snoozed' | 'dismissed'

// 看板上的信号行。J/K 在这些行之间移动焦点，E/Z/D 处理焦点所在的那一行（同今日页）。
export const BOARD_SIGNAL_ATTR = 'data-board-signal'

function boardSignalRows(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(`[${BOARD_SIGNAL_ATTR}]`))
}

/** 看板上焦点在信号行之间上下移动。没有信号行返回 false，按键留给别人。 */
export function moveBoardSignalFocus(delta: 1 | -1): boolean {
  const rows = boardSignalRows()
  if (rows.length === 0) return false
  const at = rows.findIndex((row) => row.contains(document.activeElement))
  const next =
    at < 0
      ? rows[delta > 0 ? 0 : rows.length - 1]
      : rows[Math.min(rows.length - 1, Math.max(0, at + delta))]
  next.querySelector<HTMLElement>('button')?.focus()
  next.scrollIntoView({ block: 'nearest' })
  return true
}

export function useBoardSignalKeys(
  enabled: boolean,
  onSignal: (matterId: string, signalId: number, action: SignalAction) => void
): void {
  const act = (event: KeyboardEvent, action: SignalAction): boolean => {
    // 按住不放会连发：处理完焦点到了下一行，会一路处理下去。
    if (event.repeat || matterKeysYield(event.target)) return false
    const row =
      document.activeElement instanceof HTMLElement
        ? document.activeElement.closest<HTMLElement>(`[${BOARD_SIGNAL_ATTR}]`)
        : null
    const key = row?.getAttribute(BOARD_SIGNAL_ATTR)
    if (!row || !key) return false
    event.preventDefault()
    const rows = boardSignalRows()
    const at = rows.indexOf(row)
    const neighbour = (rows[at + 1] ?? rows[at - 1])?.getAttribute(BOARD_SIGNAL_ATTR)
    const [matterId, signalId] = key.split('#')
    onSignal(matterId, Number(signalId), action)
    // 处理掉的行会消失，焦点交给相邻的一行，连续处理不用重新定位。
    if (neighbour) {
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(`[${BOARD_SIGNAL_ATTR}="${CSS.escape(neighbour)}"] button`)
          ?.focus()
      )
    }
    return true
  }
  useKeymapShortcut('mattersSignalResolve', (event) => act(event, 'resolved'), { enabled })
  useKeymapShortcut('mattersSignalSnooze', (event) => act(event, 'snoozed'), { enabled })
  useKeymapShortcut('mattersSignalDismiss', (event) => act(event, 'dismissed'), { enabled })
}
