// 把任务拖到左侧清单里的事项上。只用指针事件：跟着指针走的标签、松手落在哪一行都由这里算，
// 清单里的行只关心自己是不是正被拖到上面，任务列表只关心哪几条正在拖。

import { create } from 'zustand'

/** 清单里能放任务的行：`data-task-drop` 写的是事项编号，收集箱写 `TASK_DROP_INBOX`。 */
export const TASK_DROP_ATTR = 'data-task-drop'
export const TASK_DROP_INBOX = 'inbox'
/** 正被拖到上面的那一行。 */
export const TASK_DROP_OVER_CLASS =
  '[background-image:var(--sel-wash)] ring-[1.5px] ring-inset ring-ink-fg-3'

/** 指针移动超过这么多像素才算拖，免得点一下行也当成拖。 */
const DRAG_THRESHOLD = 6

interface TaskDragState {
  /** 正在拖的任务，没在拖时为 null。 */
  ids: readonly number[] | null
  /** 指针下面那一行的 `data-task-drop`。 */
  over: string | null
  /** 跟着指针走的标签 */
  title: string
  /** 不能移的原因。有它时松手什么也不做，标签上写着原因。 */
  blocked: string | null
  x: number
  y: number
}

const IDLE: TaskDragState = { ids: null, over: null, title: '', blocked: null, x: 0, y: 0 }

export const useTaskDrag = create<TaskDragState>(() => IDLE)

function dropAt(x: number, y: number): string | null {
  return (
    document.elementFromPoint(x, y)?.closest(`[${TASK_DROP_ATTR}]`)?.getAttribute(TASK_DROP_ATTR) ??
    null
  )
}

/** 在任务行上按下时调用。`from` 是任务现在所在的那一行，拖到它上面不算。 */
export function holdTask(
  event: { button: number; pointerType: string; clientX: number; clientY: number },
  task: {
    ids: readonly number[]
    title: string
    blocked: string | null
    from: string
    onDrop(target: string): void
  }
): void {
  if (event.button !== 0 || event.pointerType === 'touch') return
  const start = { x: event.clientX, y: event.clientY }
  let live = false

  const finish = (): void => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', finish)
    window.removeEventListener('blur', finish)
    window.removeEventListener('keydown', onKey, true)
    if (!live) return
    document.body.style.removeProperty('user-select')
    useTaskDrag.setState(IDLE)
  }
  const onMove = (move: PointerEvent): void => {
    if (!live) {
      if (Math.hypot(move.clientX - start.x, move.clientY - start.y) < DRAG_THRESHOLD) return
      live = true
      document.body.style.setProperty('user-select', 'none')
      window.getSelection()?.removeAllRanges()
    }
    const over = task.blocked === null ? dropAt(move.clientX, move.clientY) : null
    useTaskDrag.setState({
      ids: task.ids,
      title: task.title,
      blocked: task.blocked,
      over: over === task.from ? null : over,
      x: move.clientX,
      y: move.clientY
    })
  }
  const onUp = (): void => {
    const { over } = useTaskDrag.getState()
    if (live) {
      // 松手时浏览器还会补一次 click，别让它把这一行点开。
      const eat = (click: MouseEvent): void => {
        click.stopPropagation()
        click.preventDefault()
      }
      window.addEventListener('click', eat, true)
      window.setTimeout(() => window.removeEventListener('click', eat, true), 0)
    }
    const drop = live && over !== null
    finish()
    if (drop) task.onDrop(over)
  }
  const onKey = (key: KeyboardEvent): void => {
    if (key.key !== 'Escape' || !live) return
    key.preventDefault()
    key.stopPropagation()
    finish()
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', finish)
  window.addEventListener('blur', finish)
  window.addEventListener('keydown', onKey, true)
}
