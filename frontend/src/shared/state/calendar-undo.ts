// 日历写操作（删除、改期、回复邀请）的撤销入口。
//
// 日历的写入没有反向接口（请求一发出，Exchange 就会通知参会人），所以走延迟提交：界面
// 先生效，撤销窗口结束才真正发请求，撤销 = 请求从未发出。提示、计时、⌘Z、关窗即提交都由
// `@shared/lib/deferredCommit` 负责，这里只固定日历的窗口时长和参数形状。

import {
  UNDO_WINDOW_MS,
  deferCommit,
  type DeferCommitOptions,
  type DeferredCommitHandle
} from '@shared/lib/deferredCommit'

/** 日历撤销窗口（毫秒）。删除、改期、回复邀请共用；文案里的秒数从它换算，不要写死。 */
export const CALENDAR_UNDO_MS = UNDO_WINDOW_MS

export interface CalendarUndoInput {
  title: string
  subtitle?: string
  /** 窗口结束（或提示被关掉、关窗）时真正发请求。返回 Promise 时，`hide` 的条目隐藏到它
   *  结束；reject 走 `onError`。 */
  onCommit: DeferCommitOptions['commit']
  onError?: DeferCommitOptions['onError']
  hide?: DeferCommitOptions['hide']
  /** 用户撤销时恢复界面，并由调用方自己提示「已撤销…」。 */
  onUndo?: () => void
}

export function pushCalendarUndo(input: CalendarUndoInput): DeferredCommitHandle {
  return deferCommit({
    title: input.title,
    detail: input.subtitle,
    windowMs: CALENDAR_UNDO_MS,
    commit: input.onCommit,
    onError: input.onError,
    hide: input.hide,
    undo: input.onUndo,
    undoneTitle: false
  })
}
