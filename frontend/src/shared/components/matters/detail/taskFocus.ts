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

/** 把一条任务滚到中间并聚焦。这一行还没画出来时返回 false。 */
export function focusTask(itemId: number): boolean {
  const row = taskRows().find((el) => el.getAttribute(TASK_ROW_ATTR) === String(itemId))
  if (!row) return false
  row.closest('li')?.scrollIntoView?.({ block: 'center' })
  row.focus({ preventScroll: true })
  return true
}
