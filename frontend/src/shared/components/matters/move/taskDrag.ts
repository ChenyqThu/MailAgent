// 正在拖的任务。清单里的行只关心自己是不是正被拖到上面，任务列表只关心有没有在拖。

import { create } from 'zustand'

/** 清单里能放任务的行：`data-task-drop` 写的是事项编号，收集箱写 `TASK_DROP_INBOX`。 */
export const TASK_DROP_ATTR = 'data-task-drop'
export const TASK_DROP_INBOX = 'inbox'

interface TaskDragState {
  /** 正在拖的任务，没在拖时为 null。 */
  ids: readonly number[] | null
  /** 指针下面那一行的 `data-task-drop`。 */
  over: string | null
}

export const useTaskDrag = create<TaskDragState>(() => ({ ids: null, over: null }))
