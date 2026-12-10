// 选中锚点 / 改期 override 的同一把尺子 —— `${id}-${occurrence_start_iso}`。
//
// 🔴 有意是**零依赖叶子模块**: 原本住在 lib/key-nav.ts, 但那个文件顶层拉
// hooks/useCalendarEvents (react-query + mailApi), 想在 node 环境直测的纯函数
// (lib/conflict.ts) 一 import 就把整条链拖进来。手抄一份 `${id}-${start}` 等于
// 用两把尺子 (形状一变 override 静默失配), 所以下沉而不是复制。
// key-nav.ts 原样再导出, 既有 4 处消费点无需改。

import type { CalendarEventOccurrence } from '@shared/api/types'

export function occurrenceKey(occ: CalendarEventOccurrence): string {
  return `${occ.id}-${occ.occurrence_start_iso}`
}

/** 周期会议里的一场：展开出来的场次，或单独改过的例外场次（后者 is_recurrence_instance=false）。 */
export function isSeriesMember(occ: CalendarEventOccurrence): boolean {
  return occ.is_recurrence_instance || !!occ.recurrence_id
}

/** 这一场的原始起点，按场次删除、改期、回复时传给后端的 recurrenceId。 */
export function occurrenceOriginIso(occ: CalendarEventOccurrence): string {
  return occ.recurrence_id || occ.occurrence_start_iso
}

/** 在最新数据里找到同一场。改期会换起点、例外行会换 id，所以按 UID 加原始起点认；非周期日程
 *  只有一场，按 UID 认就够。找不到返回 null。 */
export function findLiveOccurrence(
  occs: readonly CalendarEventOccurrence[],
  target: CalendarEventOccurrence
): CalendarEventOccurrence | null {
  const same = occs.filter((o) => o.ical_uid === target.ical_uid)
  const originMs = Date.parse(occurrenceOriginIso(target))
  const hit = same.find((o) => Date.parse(occurrenceOriginIso(o)) === originMs)
  if (hit) return hit
  return same.length === 1 && !isSeriesMember(target) && !isSeriesMember(same[0]) ? same[0] : null
}
