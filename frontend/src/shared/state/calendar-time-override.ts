// Lane C (#5) — 拖拽改期和编辑日程的本地乐观 override。
//
// 为什么需要它: calendar-undo 是 **commit-delay** 模型 (8s 窗口内点撤销 = 请求
// 从未发出), 所以松手那一刻服务端还什么都不知道; 视图若只认 react-query 缓存,
// 块会立刻弹回原位, 8s 后再跳到新位。这层薄 override 按 occurrence key 盖住
// 缓存里的起止时间, 让「松手即定位」成立。
//
// TTL 必须盖住整条链, 否则中途露出旧值:
//   落手 → 8s 撤销窗口 → PATCH (CalDAV PUT, **不写本地 calendar_event**;
//   src/api/routers/calendar.py::update_event 三分支全部只调 CalDAVWriter,
//   随后 _publish_calendar_synced 明写「本地 SQLite 行要等下轮 CalDAV reconcile
//   才落」) → CalendarSyncWorker 下一轮 (poll_interval=60s) 才把新时间拉回本地。
// 所以从落手算起通常 8 + 60 + reconcile ≈ 73s 本地库才是新值; TTL 取 90s 留余量。
// 撤销窗口会被悬停暂停拉长, 所以 useEventReschedule 在真正提交时重新计一次 TTL。
//
// TTL 到点前服务端事实通常已经回来了: reconcile 一落, occurrence_start_iso 变成
// 新值 → override key (`${id}-${原始 start}`) 不再匹配任何块 → 自动让位, 不需要
// 谁来清。TTL 只是「服务端始终没变」时的兜底。PATCH 失败由调用方立即 clear。
//
// 🔴 有意**不**用 `calendar.synced` 事件来清: PATCH 成功那一刻 router 自己就发一发
// (calendar.py:795), 那发是我们自己写操作的回声、不代表 reconcile 落库, 拿它当清
// 信号 = 立刻退回旧值。
//
// _timers 与 toast.ts 同模式: 模块级 Map<key, timeout>, zustand state
// 保持纯 serializable。

import { create } from 'zustand'

import type { CalendarEventAttendee } from '@shared/api/types'

/** 乐观 override 存活时长 (ms)。见文件头: 盖住 8s 撤销窗口 + 60s worker 回填 + 余量。 */
export const OVERRIDE_TTL_MS = 90_000

/** 只放改过的字段；没放的照服务端数据显示。 */
export interface CalendarTimeOverride {
  startIso?: string
  endIso?: string
  isAllDay?: boolean
  summary?: string
  location?: string
  /** 带与会者的编辑要等撤销窗口过了才提交：这期间侧栏和再次编辑按改后的名单和描述显示。 */
  attendees?: CalendarEventAttendee[]
  description?: string
}

interface OverrideStore {
  /** key = `${occ.id}-${occ.occurrence_start_iso}` (occurrenceKey, 恒取**原始**
   *  occurrence —— 同一块被连拖两次时覆盖同一条, 不产生链)。编辑整个系列的标题和地点
   *  用 `series:${uid}` (lib/pendingWrites seriesOverrideKey)。 */
  overrides: Record<string, CalendarTimeOverride>
  set(key: string, value: CalendarTimeOverride, ttlMs?: number): void
  clear(key: string): void
  /** test only — 清所有 entry + timer。 */
  _reset(): void
}

const _timers = new Map<string, ReturnType<typeof setTimeout>>()

function clearTimerFor(key: string): void {
  const tid = _timers.get(key)
  if (tid !== undefined) {
    clearTimeout(tid)
    _timers.delete(key)
  }
}

function dropKey(state: OverrideStore, key: string): Partial<OverrideStore> | null {
  if (!(key in state.overrides)) return null
  const next = { ...state.overrides }
  delete next[key]
  return { overrides: next }
}

/** 又改回以前用过的起点时先调用：更早那次改期留下的覆盖正是按这个起点存的，不清掉的话，同步
 *  回来后它会重新对上，把日程显示到更早改的时间。只用于有自己一行的日程；周期会议展开的场次
 *  共用主事件的 id，同一起点可能是别的场次。 */
export function dropOverrideAtStart(eventId: number, startIso: string): void {
  const { overrides, clear } = useCalendarTimeOverrides.getState()
  const prefix = `${eventId}-`
  const startMs = Date.parse(startIso)
  for (const key of Object.keys(overrides)) {
    if (key.startsWith(prefix) && Date.parse(key.slice(prefix.length)) === startMs) clear(key)
  }
}

export const useCalendarTimeOverrides = create<OverrideStore>((set, get) => ({
  overrides: {},
  set(key, value, ttlMs = OVERRIDE_TTL_MS) {
    clearTimerFor(key)
    set((s) => ({ overrides: { ...s.overrides, [key]: value } }))
    const tid = setTimeout(() => {
      _timers.delete(key)
      const patch = dropKey(get(), key)
      if (patch) set(patch)
    }, ttlMs)
    _timers.set(key, tid)
  },
  clear(key) {
    clearTimerFor(key)
    const patch = dropKey(get(), key)
    if (patch) set(patch)
  },
  _reset() {
    for (const tid of _timers.values()) clearTimeout(tid)
    _timers.clear()
    set({ overrides: {} })
  }
}))
