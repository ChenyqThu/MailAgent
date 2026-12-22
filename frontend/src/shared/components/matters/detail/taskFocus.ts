// 任务列表里的键盘焦点。J / K 在事项之间移动；焦点已经在任务上时改为在任务之间移动。

export const TASK_ROW_ATTR = 'data-task-row'

function taskRows(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(`[${TASK_ROW_ATTR}]`))
}

/** 焦点在任务列表里时移到上一条或下一条，到头不动。不在列表里返回 false，按键留给别人。 */
export function moveTaskFocus(delta: 1 | -1): boolean {
  const list = document.activeElement?.closest('[data-task-list]')
  if (!list) return false
  const rows = taskRows()
  const at = rows.findIndex((row) => row.closest('li')?.contains(document.activeElement))
  const next = at < 0 ? rows[delta > 0 ? 0 : rows.length - 1] : (rows[at + delta] ?? rows[at])
  next?.focus()
  next?.scrollIntoView?.({ block: 'nearest' })
  return true
}

/** 聚焦一行（任务编号，或单独成行的卡片编号）。这一行还没画出来时返回 false。 */
export function focusTask(key: number | string, block: 'center' | 'nearest' = 'nearest'): boolean {
  const row = taskRows().find((el) => el.getAttribute(TASK_ROW_ATTR) === String(key))
  if (!row) return false
  row.closest('li')?.scrollIntoView?.({ block })
  row.focus({ preventScroll: true })
  return true
}

/** 这几条离开列表以后焦点该去哪一行：先往下找，没有就往上。 */
export function taskAfter(ids: readonly number[]): string | null {
  const keys = taskRows().map((row) => row.getAttribute(TASK_ROW_ATTR) ?? '')
  const leaving = new Set(ids.map(String))
  const at = keys.findIndex((key) => leaving.has(key))
  if (at < 0) return null
  return keys.slice(at).find((key) => !leaving.has(key)) ?? keys[at - 1] ?? null
}
