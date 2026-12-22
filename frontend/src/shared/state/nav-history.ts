// 前进后退的历史：一条记录 = 主菜单（place）+ 页面里的一块（container，如文件夹）+ 具体条目
// （item，如一封邮件）。这里只管记录和位置，不认识路由和各页面；怎么读当前位置、怎么回去在
// navigation/useNavHistory.ts。只存内存，重启后从空的开始。
//
// 记录规则（record）：
//   - 三样都没变：原位更新（标题、筛选、搜索词），退回来时用的是最后的样子；
//   - 变了：截掉后面的「前进」段，新增一条；
//   - 同一个主菜单里，页面替用户选的（auto）、页面还没定下来时先占位的（pending）、停留不到
//     DWELL_MS 就换掉的，都不算一站，原位换成新的。

import { create } from 'zustand'

// 只引类型：本模块是叶子 store，运行时不依赖 registry。
import type { NavDomain } from '@shared/navigation/registry'

/** 主菜单各域，加上不归任何域的搜索页和内置浏览器。 */
export type HistoryPlace = NavDomain | 'search' | 'browser'

export interface HistorySpot {
  readonly place: HistoryPlace
  readonly container: string
  /** null = 页面里没有打开具体条目。 */
  readonly item: string | number | null
}

export interface HistorySnapshot extends HistorySpot {
  readonly title: string | null
  readonly pathname: string
  readonly search: Record<string, unknown>
  /** 筛选、搜索词、分页签这类页内状态，形状由各页自己定。 */
  readonly view: unknown
  /** 这个条目是页面替用户选的。 */
  readonly auto?: boolean
  /** 页面还没定下来打开哪一条。 */
  readonly pending?: boolean
}

export interface HistoryEntry extends HistorySnapshot {
  /** 到这里的时刻；退回来的记 0，不受停留时间约束。 */
  readonly at: number
  /** 离开时正文滚到哪里。 */
  readonly scrollTop?: number
}

export const HISTORY_LIMIT = 50
export const DWELL_MS = 600
/** 发起跳转后多久还没到，就当作被拦下了。 */
const REPLAY_TIMEOUT_MS = 3000

interface NavHistoryStore {
  entries: readonly HistoryEntry[]
  index: number
  /** 正在回到的那条：到了那一页才移动 index，被拦下就停在原处。 */
  replay: { index: number; at: number } | null
  /** 等页面取走的恢复请求（页内状态只有页面自己能放回去）。 */
  restore: HistoryEntry | null
}

const EMPTY: NavHistoryStore = { entries: [], index: -1, replay: null, restore: null }

export const useNavHistory = create<NavHistoryStore>(() => EMPTY)

export const canGoBack = (s: NavHistoryStore): boolean => s.index > 0
export const canGoForward = (s: NavHistoryStore): boolean => s.index < s.entries.length - 1

function sameSpot(a: HistorySpot, b: HistorySpot): boolean {
  return a.place === b.place && a.container === b.container && a.item === b.item
}

function withEntry(
  entries: readonly HistoryEntry[],
  index: number,
  entry: HistoryEntry
): HistoryEntry[] {
  return entries.map((e, i) => (i === index ? entry : e))
}

export function recordSnapshot(snapshot: HistorySnapshot, now = Date.now()): void {
  const { entries, index } = useNavHistory.getState()
  const current = entries[index]
  if (current === undefined) {
    useNavHistory.setState({ entries: [{ ...snapshot, at: now }], index: 0 })
    return
  }
  if (sameSpot(current, snapshot)) {
    const next = {
      ...snapshot,
      title: snapshot.title ?? current.title,
      at: current.at,
      scrollTop: current.scrollTop
    }
    useNavHistory.setState({ entries: withEntry(entries, index, next) })
    return
  }
  const brief = now - current.at < DWELL_MS
  const inPlace = current.place === snapshot.place && (snapshot.auto || current.pending || brief)
  if (!inPlace) {
    const kept = [...entries.slice(0, index + 1), { ...snapshot, at: now }].slice(-HISTORY_LIMIT)
    useNavHistory.setState({ entries: kept, index: kept.length - 1 })
    return
  }
  // 用户自己很快又换了一条才截掉「前进」段；页面自己换的不截。
  const rest = snapshot.auto || current.pending ? entries : entries.slice(0, index + 1)
  const before = entries[index - 1]
  if (before !== undefined && sameSpot(before, snapshot)) {
    // 换完和前一条一样了：并成一条。
    const merged = withEntry(rest, index - 1, { ...before, ...snapshot })
    merged.splice(index, 1)
    useNavHistory.setState({ entries: merged, index: index - 1 })
    return
  }
  useNavHistory.setState({ entries: withEntry(rest, index, { ...snapshot, at: now }) })
}

/** 准备回到第 target 条。返回那一条；不存在就返回 null。 */
export function beginReplay(target: number, now = Date.now()): HistoryEntry | null {
  const entry = useNavHistory.getState().entries[target]
  if (entry === undefined) return null
  useNavHistory.setState({ replay: { index: target, at: now }, restore: entry })
  return entry
}

export function cancelReplay(): void {
  useNavHistory.setState({ replay: null, restore: null })
}

type Location = Pick<HistorySnapshot, 'place' | 'pathname' | 'search'>

function sameLocation(a: Location, b: Location): boolean {
  return (
    a.place === b.place &&
    a.pathname === b.pathname &&
    JSON.stringify(a.search) === JSON.stringify(b.search)
  )
}

/** 路由停在 here 时调用：正是要回到的那一页就移动位置。 */
export function settleReplay(here: Location, now = Date.now()): void {
  const { replay, entries, index } = useNavHistory.getState()
  if (replay === null) return
  const target = entries[replay.index]
  if (target !== undefined && sameLocation(target, here)) {
    arriveAt(replay.index)
  } else if (here.place !== entries[index]?.place || now - replay.at > REPLAY_TIMEOUT_MS) {
    // 去了别处，或一直没动。
    cancelReplay()
  }
}

/** 已经在第 target 条上了。页面随后报上来的内容可能和记录不同（条目已经没了），以页面为准。 */
export function arriveAt(target: number): void {
  const { entries } = useNavHistory.getState()
  const entry = entries[target]
  if (entry === undefined) return
  useNavHistory.setState({
    entries: withEntry(entries, target, { ...entry, at: 0, pending: true }),
    index: target,
    replay: null
  })
}

/** 浏览器自己的后退 / 前进落在 here 上：移到那个方向上最近的一条，没有就不动。 */
export function arriveByBrowser(direction: -1 | 1, here: Location): void {
  const { entries, index } = useNavHistory.getState()
  for (let i = index + direction; i >= 0 && i < entries.length; i += direction) {
    if (!sameLocation(entries[i], here)) continue
    arriveAt(i)
    return
  }
}

/** 页面取走恢复请求。 */
export function takeRestore(): void {
  useNavHistory.setState({ restore: null })
}

/** 条目换了 id（草稿保存后服务端换行、新对话发出第一条）：记录跟着换。 */
export function renameHistoryItem(place: HistoryPlace, from: number, to: number): void {
  const { entries } = useNavHistory.getState()
  if (!entries.some((e) => e.place === place && e.item === from)) return
  useNavHistory.setState({
    entries: entries.map((e) => (e.place === place && e.item === from ? { ...e, item: to } : e))
  })
}

/** 条目被删了：别的位置上的记录去掉；正停在它上面的那条留个空位，由页面接着报上来的内容顶替。
 *  不去掉的话，每次后退都会撞回这条已经没有的东西。 */
export function dropHistoryItem(place: HistoryPlace, item: string | number): void {
  const { entries, index } = useNavHistory.getState()
  if (!entries.some((e) => e.place === place && e.item === item)) return
  const kept: HistoryEntry[] = []
  let at = index
  entries.forEach((entry, i) => {
    const gone = entry.place === place && entry.item === item
    const next = gone && i === index ? { ...entry, item: null, title: null, pending: true } : entry
    const last = kept.at(-1)
    if ((gone && i !== index) || (last !== undefined && sameSpot(last, next))) {
      if (i <= index) at -= 1
    } else kept.push(next)
  })
  useNavHistory.setState({ entries: kept, index: Math.max(0, at) })
}

/** 离开一个条目时记下正文滚到哪里。 */
export function rememberHistoryScroll(
  place: HistoryPlace,
  item: string | number,
  scrollTop: number
): void {
  const { entries } = useNavHistory.getState()
  if (!entries.some((e) => e.place === place && e.item === item)) return
  useNavHistory.setState({
    entries: entries.map((e) => (e.place === place && e.item === item ? { ...e, scrollTop } : e))
  })
}

/** test-only：清空历史。生产代码不要调。 */
export function __resetNavHistoryForTest(): void {
  useNavHistory.setState(EMPTY)
}
