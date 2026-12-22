// 顶栏标签条：当前主菜单自己的标签，每个标签宽度实测后 clamp 到 TAB_MIN-TAB_MAX。放得下时「新标签页」
// 钮跟在最后一个标签右侧；放不下时标签在 .tstrip-scroll 里横向滚动，钮在滚动区外，停在右端。
// TitleBar 按主菜单给它 key，切主菜单时整条换掉，不播逐个开合动画。
//
// 状态全部来自 useTabWorkspace；本组件只消费 activate / close / reorder —— openTab
// 与它的静默 LRU 驱逐在列表点击侧（Lane W），内容区的切换淡入也在那边。
//
// 拖拽排序（P5）：dnd-kit 最薄接法（DndContext + horizontalListSortingStrategy +
// useSortable，整标签即拖柄，8px 起拖保住 × 与激活的点击）。拖拽期间 DOM 序仍是
// store 序、位移全靠 transform；🔴 滑动面不跟随标签 DOM（绝对定位
// 兄弟），所以坐标必须按**乐观顺序**（dragOrder projection）算 —— 否则拖过激活标签
// 时选中底停在旧格（劈叉）。落位时 reorderTab 与 projection 清除同批渲染：DOM 重排
// 与 transform 归零相抵，无旧序帧。
//
// 几何：🔴 对象标签宽度用 ResizeObserver 量 .tstrip 的**实际**宽度算（原型
// 的 1440 固定窗宽公式只是参考，实现必须响应实际宽度）。滑动面的
// left/width 由这里算好写内联 style，缓动在 authored CSS（.tstrip-surface）。它和标签同在滚动内容里，
// 坐标从滚动内容左缘算起，滚动时一起走。
//
// 开合动效（dogfood 轮4）：AnimatePresence-lite —— 渲染列表 = store 标签 + 「幽灵」
// （刚被关掉、还在收缩淡出的标签，到点卸载）。所有宽度变化（收缩 / 长出 / 余下标签的
// reflow）与滑动面共用同一条 --tstrip-dur/--tstrip-ease：同曲线同时长的宽度过渡做线性
// 组合仍在同曲线上，morph 面的 left 过渡才能与标签实际位置逐帧咬合。测量继续走
// offset*（纯布局量，不被 transform 污染 —— motion 测量陷阱），不引 FLIP。
//
// 键盘：整条只占一个 Tab 停靠点（roving tabindex），←/→/Home/End 移动焦点，Delete/⌫ 关标签。
// 用鼠标点出来的焦点不接管这几个键 —— 点完标签接着按方向键，是想操作下面的页面（日历翻周）。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type Modifier
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  useSortable
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'

import { Globe, Pin } from 'lucide-react'

import { PlusIcon, SearchIcon, XIcon } from '@shared/components/icons'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { matchesKeymap, useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { NAV_DOMAINS } from '@shared/navigation/registry'
import { isCommandQuery, useTabSearch } from '@shared/state/search-session'
import { reopenClosedTab } from '@shared/state/tab-commands'
import {
  closableTabs,
  closeTabs,
  openSearchTab,
  requestCloseTab
} from '@shared/state/tab-workspace-bridge'
import {
  TAB_KIND_DOMAIN,
  canPin,
  isTabbedDomain,
  selectActiveId,
  selectReopenable,
  tabsInDomain,
  useTabWorkspace,
  type TabDescriptor,
  type TabId
} from '@shared/state/tab-workspace'

// 这四个与 authored CSS（.tstrip / .tstrip-tabs / .tstrip-plus）是同一份数，改任一侧必须同步另一侧。
const TAB_GAP = 2
/** 滚动内容两端的留白：滑动面两侧的外凹圆角画在这里。 */
const TABS_PAD = 12
/** 标签条右端的留白。 */
const STRIP_END = 12
/** 「+」钮占的宽度：28 宽，往左收进 TABS_PAD 6。 */
const PLUS_SLOT = 22
/** 最窄时，保留了的当前标签（图标、图钉、× 都在）标题仍有四个汉字加省略号。 */
const TAB_MIN = 148
const TAB_MAX = 190
/** 没保留的标签悬停时，图钉盖在标题末尾；窄于这个宽度就不出现，由右键菜单保留。 */
const PIN_ON_HOVER_MIN = 164
/** 被遮住的一侧渐隐的宽度，与 --tstrip-fade 是同一份数。标签滚入视野时让出这一段。 */
const EDGE_FADE = 28
/** 动效收尾时点（幽灵卸载 / 入场标记摘除）= --tstrip-dur(440) + 一帧余量。
 *  改 CSS 时长必须同步这里。 */
const TAB_ANIM_MS = 480
/** 拖拽期间被挤开标签的位移过渡 —— 与 --tstrip-dur/--tstrip-ease 是同一份数
 *  （改 CSS 必须同步这里，同 TAB_ANIM_MS）：位移 transform 与滑动面的 left 过渡
 *  同曲线同时长，才能与被挤开的标签逐帧咬合。 */
const DRAG_TRANSITION = { duration: 440, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' }
/** 拖拽限横轴：标签条是一行，纵向位移只会把标签拽出条外。@dnd-kit/modifiers 未装，
 *  一行的事不值得为它加包。 */
const horizontalOnly: Modifier = ({ transform }) => ({ ...transform, y: 0 })

/** 指针进到两端各一成半以内时滚动；只滚标签条，且只横着滚。 */
const DRAG_SCROLL = {
  acceleration: 3,
  threshold: { x: 0.15, y: 0 },
  canScroll: (el: Element) => el.classList.contains('tstrip-scroll')
}

const NO_DRAG = { WebkitAppRegion: 'no-drag' } as React.CSSProperties
/** 可点的范围由滚动区一次划出来。这个属性会往下继承，标签各自再划一份的话，滚出视野的标签仍按原位
 *  占着顶栏别处的空白，那里就拖不动窗口了。 */
const REGION_NONE = { WebkitAppRegion: 'initial' } as React.CSSProperties

/** 「新标签页」钮在焦点序里的键；标签用自己的 id。 */
const PLUS_KEY = 'plus'
const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70'

function stripKeyOf(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null
  return target.closest<HTMLElement>('[data-strip-key]')?.dataset.stripKey ?? null
}

// ── 渲染列表 diff（AnimatePresence-lite）────────────────────────────────────

interface StripItem {
  readonly tab: TabDescriptor
  /** 幽灵：store 里已没有它，正在收缩淡出，到点卸载。 */
  readonly closing: boolean
  /** 刚开出来的（boot 存量不算）→ 播一次从 0 宽长出的入场；到点摘标记。 */
  readonly entering: boolean
}

function sameItems(a: readonly StripItem[], b: readonly StripItem[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].tab !== b[i].tab || a[i].closing !== b[i].closing || a[i].entering !== b[i].entering) {
      return false
    }
  }
  return true
}

/** store 标签集 → 渲染列表。三条规则：
 *  1. 消失的标签变幽灵留在原位收缩（reduceMotion 下直接丢弃）；
 *  2. 新出现的标签按 store 序追加并标记入场（新增只会 append）；
 *  3. 🔴 「一删一增且落在同一格」= 原位换身（replaceActiveTab 的 J/K 翻页、
 *     retargetTab 的草稿换锚）——是同一个标签换了目标，不是关一个开一个，
 *     进/退场都不播（否则连按 J 翻十封邮件会闪十次动画）。
 *  兜底：diff 后存活项的顺序必须与 store 完全一致，对不上就放弃本轮动画、直接镜像
 *  store —— 幽灵只是观感，顺序错了滑动面会指错格。拖拽排序（reorderTab 落位）走的
 *  就是这条：**有意的**——dnd-kit 的 transform 归零与 DOM 重排相抵，不需要第二层动画。 */
function diffStripItems(
  prev: readonly StripItem[],
  tabs: readonly TabDescriptor[],
  reduceMotion: boolean
): readonly StripItem[] {
  const byId = new Map(tabs.map((t) => [t.id, t]))
  const prevIds = new Set(prev.map((i) => i.tab.id))
  const live = prev.filter((i) => !i.closing)
  const removed = live.filter((i) => !byId.has(i.tab.id))
  const added = tabs.filter((t) => !prevIds.has(t.id))
  const swap =
    removed.length === 1 &&
    added.length === 1 &&
    live.findIndex((i) => i.tab.id === removed[0].tab.id) ===
      tabs.findIndex((t) => t.id === added[0].id)

  const next: StripItem[] = []
  const placed = new Set<TabId>()
  for (const item of prev) {
    const liveTab = byId.get(item.tab.id)
    if (liveTab !== undefined) {
      // 幽灵期间被重新打开（⌘⇧T 秒回）：store 把它追加在末尾 —— 丢幽灵，走下面的
      // 追加分支落到 store 的位置上（原位复活会让渲染序偏离 store 序）。
      if (item.closing) continue
      next.push(
        item.tab === liveTab ? item : { tab: liveTab, closing: false, entering: item.entering }
      )
      placed.add(liveTab.id)
      continue
    }
    if (item.closing) {
      next.push(item)
      continue
    }
    if (swap && item.tab.id === removed[0].tab.id) {
      next.push({ tab: added[0], closing: false, entering: false })
      placed.add(added[0].id)
      continue
    }
    if (reduceMotion) continue
    next.push({ tab: item.tab, closing: true, entering: false })
  }
  for (const t of tabs) {
    if (placed.has(t.id)) continue
    next.push({ tab: t, closing: false, entering: !reduceMotion })
  }

  const liveIds = next.filter((i) => !i.closing).map((i) => i.tab.id)
  if (liveIds.length !== tabs.length || liveIds.some((id, i) => id !== tabs[i].id)) {
    return tabs.map((t) => ({ tab: t, closing: false, entering: false }))
  }
  return sameItems(prev, next) ? prev : next
}

export function TabStrip(): React.ReactElement {
  const { t } = useTranslation()
  const allTabs = useTabWorkspace((s) => s.tabs)
  const domain = useTabWorkspace((s) => s.domain)
  const tabs = useMemo(() => tabsInDomain(allTabs, domain), [allTabs, domain])
  const active = useTabWorkspace(selectActiveId)
  const activateTab = useTabWorkspace((s) => s.activateTab)
  const reorderTab = useTabWorkspace((s) => s.reorderTab)
  const reduceMotion = useReducedMotion()

  // 拖拽中的乐观顺序（null = 没在拖）。只喂滑动面/断口的坐标计算 —— DOM 序在拖拽
  // 期间保持 store 序，位移由 dnd-kit 的 transform 表达（文件头注释）。
  const [dragOrder, setDragOrder] = useState<readonly TabId[] | null>(null)
  // 8px 起拖（同 SortableBoard 的取值）：× 钮与激活点击都在阈值内不受影响。
  // KeyboardSensor 有意不挂 —— Enter/Space 已是标签的激活键，挂上会抢按键。
  // 键盘重排走 Shift+← / →（onStripKeyDown）和右键菜单的「向左移 / 向右移」。
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }))

  const stripRef = useRef<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  // 量到之前不画标签：先画后改宽会触发宽度过渡，换主菜单时整排标签都要长一次。
  const [stripW, setStripW] = useState<number | null>(null)
  /** 哪一侧还有被遮住的标签。 */
  const [hidden, setHidden] = useState({ left: false, right: false })

  // 渲染列表（store 标签 + 幽灵）。boot 存量直接入列不播入场。
  const [items, setItems] = useState<readonly StripItem[]>(() =>
    tabs.map((tab) => ({ tab, closing: false, entering: false }))
  )
  const itemsRef = useRef(items)
  // 动效收尾定时：exit = 幽灵到点卸载；enter = 入场标记到点摘除（class 挂着不摘，
  // 下次同 id 复用元素时会看不出「这次没播」，测试也数不准）。同 id 同时刻只有一种。
  const animTimers = useRef(new Map<TabId, { kind: 'exit' | 'enter'; timer: number }>())

  useLayoutEffect(() => {
    const next = diffStripItems(itemsRef.current, tabs, reduceMotion)
    if (next !== itemsRef.current) {
      itemsRef.current = next
      setItems(next)
    }
    const timers = animTimers.current
    const want = new Map<TabId, 'exit' | 'enter'>()
    for (const item of next) {
      if (item.closing) want.set(item.tab.id, 'exit')
      else if (item.entering) want.set(item.tab.id, 'enter')
    }
    // 态翻转（幽灵被复活 / 入场标签被关成幽灵）→ 旧定时作废重排。
    for (const [id, entry] of timers) {
      if (want.get(id) === entry.kind) continue
      window.clearTimeout(entry.timer)
      timers.delete(id)
    }
    for (const [id, kind] of want) {
      if (timers.has(id)) continue
      timers.set(id, {
        kind,
        timer: window.setTimeout(() => {
          timers.delete(id)
          itemsRef.current =
            kind === 'exit'
              ? itemsRef.current.filter((i) => !(i.closing && i.tab.id === id))
              : itemsRef.current.map((i) =>
                  i.tab.id === id && i.entering ? { ...i, entering: false } : i
                )
          setItems(itemsRef.current)
        }, TAB_ANIM_MS)
      })
    }
  }, [tabs, reduceMotion])

  useEffect(() => {
    const timers = animTimers.current
    return () => {
      for (const entry of timers.values()) window.clearTimeout(entry.timer)
    }
  }, [])

  const syncHidden = useCallback((): void => {
    const el = scrollRef.current
    if (el === null) return
    const left = el.scrollLeft > TABS_PAD
    const right = el.scrollWidth - el.clientWidth - el.scrollLeft > TABS_PAD
    setHidden((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
  }, [])

  useLayoutEffect(() => {
    const strip = stripRef.current
    const scroll = scrollRef.current
    if (strip === null || scroll === null) return
    const measure = (): void => {
      // offset* 是纯布局量，不被 transform 污染。标签条是 flex-1，宽度不随标签变。
      setStripW(strip.offsetWidth)
      syncHidden()
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(strip)
    // 开合动画里标签一路在变宽变窄，两侧遮没遮住跟着变。
    if (scroll.firstElementChild !== null) ro.observe(scroll.firstElementChild)
    // React 的 onWheel 是 passive 的，拦不住默认滚动，只能自己挂。
    const onWheel = (e: WheelEvent): void => {
      if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      if (scroll.scrollWidth <= scroll.clientWidth) return
      e.preventDefault()
      scroll.scrollLeft += e.deltaY
    }
    scroll.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      ro.disconnect()
      scroll.removeEventListener('wheel', onWheel)
    }
  }, [syncHidden])

  // 没有标签的主菜单里只有它自己那个搜索页或内置浏览器，不带「新标签页」。
  const showPlus = isTabbedDomain(domain)
  const n = tabs.length
  const room =
    (stripW ?? 0) - STRIP_END - (showPlus ? PLUS_SLOT : 0) - TABS_PAD * 2 - TAB_GAP * (n - 1)
  const fitW = n === 0 ? TAB_MAX : Math.floor(room / n)
  const tabW = Math.max(TAB_MIN, Math.min(TAB_MAX, fitW))
  const overflowing = fitW < TAB_MIN

  // 滑动面：滑到激活标签那一格，没有激活的标签时不画。left/width 变更由 CSS 过渡接管 ⇒ 切换
  // 是滑动不是硬切。坐标按**视觉**序算：平时 = store 序（幽灵不占格）；拖拽期间 = 乐观顺序 dragOrder —— 激活标签被
  // 挤开一格时它的 transform 位移与本面的 left 位移同曲线同时长，逐帧咬合（文件头注释）。
  const liveIds = tabs.map((tb) => tb.id)
  // dragOrder 里可能残留拖拽期间被 ⌘W 关掉的 id —— 过滤到现存集，别让幽灵占格。
  const visualIds = dragOrder === null ? liveIds : dragOrder.filter((id) => liveIds.includes(id))
  // 格号 = 激活标签在**视觉序**里的下标。
  const activeIndex = active === null ? -1 : visualIds.indexOf(active)

  /** 把一个标签滚到看得见的地方，让出渐隐那一段；已经看得见就不动。位置按落定后的几何算，不读还在
   *  动画中的标签。 */
  const reveal = (id: TabId | null, smooth: boolean): void => {
    const el = scrollRef.current
    const at = id === null ? -1 : liveIds.indexOf(id)
    if (el === null || at < 0 || !overflowing) return
    const left = TABS_PAD + at * (tabW + TAB_GAP)
    const min = left + tabW + EDGE_FADE - el.clientWidth
    const max = left - EDGE_FADE
    const to = el.scrollLeft > max ? max : el.scrollLeft < min ? min : null
    if (to === null) return
    el.scrollTo({
      left: Math.max(0, to),
      behavior: smooth && !reduceMotion ? 'smooth' : 'instant'
    })
  }

  // 当前标签换了，或窗口、标签变窄了，就滚过去。用户自己滚开、关掉或挪动别的标签时不拽回来。
  const revealedRef = useRef<TabId | null>(null)
  useLayoutEffect(() => {
    if (stripW === null) return
    const from = revealedRef.current
    revealedRef.current = active
    reveal(active, from !== null && from !== active)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, tabW, overflowing, stripW])

  const onTabDragOver = (event: DragOverEvent): void => {
    if (event.over === null) return
    const from = liveIds.indexOf(String(event.active.id))
    const to = liveIds.indexOf(String(event.over.id))
    setDragOrder(from < 0 || to < 0 ? null : arrayMove(liveIds, from, to))
  }

  const onTabDragEnd = (event: DragEndEvent): void => {
    // store 更新与 projection 清除同一个事件批渲染（React 18 自动合批）：
    // DOM 重排与 transform 归零相抵 ⇒ 没有旧序帧，滑动面坐标也不动（乐观序 = 新序）。
    setDragOrder(null)
    if (event.over === null) return
    const to = liveIds.indexOf(String(event.over.id))
    if (to >= 0) reorderTab(String(event.active.id), to)
  }

  // ── 键盘 ──
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const order = showPlus ? [...liveIds, PLUS_KEY] : liveIds
  /** 唯一可被 Tab 到的那一项：焦点所在的，否则是当前标签，再否则是第一项。 */
  const tabStop = focusKey !== null && order.includes(focusKey) ? focusKey : (active ?? order[0])
  /** 焦点是不是用键盘移进来的。 */
  const keyboardFocusRef = useRef(false)
  useKeymapPresence(['tabMove', 'tabCloseFocused'])
  const lastInputRef = useRef<'keyboard' | 'pointer'>('pointer')
  /** 切到别的窗口时焦点所在的元素。切回来会再触发一次 focus，那次不算重新移入。 */
  const windowBlurredRef = useRef<EventTarget | null>(null)
  useEffect(() => {
    const onKey = (): void => {
      lastInputRef.current = 'keyboard'
    }
    const onPointer = (): void => {
      lastInputRef.current = 'pointer'
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPointer, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onPointer, true)
    }
  }, [])

  const elementOf = useCallback(
    (key: string): HTMLElement | null =>
      [...(stripRef.current?.querySelectorAll<HTMLElement>('[data-strip-key]') ?? [])].find(
        (el) => el.dataset.stripKey === key
      ) ?? null,
    []
  )

  // 焦点所在的标签没了（可能是存完草稿之后才关的）：焦点移到补上来的那个，不掉到页面上。
  const prevIdsRef = useRef<readonly TabId[]>(liveIds)
  useLayoutEffect(() => {
    const before = prevIdsRef.current
    const now = tabs.map((tb) => tb.id)
    prevIdsRef.current = now
    if (focusKey === null || !keyboardFocusRef.current || now.includes(focusKey)) return
    const at = before.indexOf(focusKey)
    if (at < 0) return
    const focused = document.activeElement
    if (focused !== null && focused !== document.body && !stripRef.current?.contains(focused))
      return
    elementOf(now[at] ?? now[at - 1] ?? PLUS_KEY)?.focus()
  }, [tabs, focusKey, elementOf])

  // 键盘挪过位置的标签：DOM 换位后焦点可能掉，重排落地后放回它身上。
  const refocusAfterMoveRef = useRef<TabId | null>(null)
  useLayoutEffect(() => {
    const id = refocusAfterMoveRef.current
    if (id === null) return
    refocusAfterMoveRef.current = null
    elementOf(id)?.focus({ preventScroll: true })
    reveal(id, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs, elementOf])
  /** 把标签左右挪一格；已经在头上就不动，返回 false。 */
  const moveTab = (id: TabId, step: -1 | 1): boolean => {
    const at = liveIds.indexOf(id)
    const to = at + step
    if (at < 0 || to < 0 || to >= liveIds.length) return false
    reorderTab(id, to)
    return true
  }

  // ── 右键菜单 ──
  const [menuId, setMenuId] = useState<TabId | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuTriggerRef = useRef<HTMLElement | null>(null)
  const canReopen = useTabWorkspace((s) => selectReopenable(s) !== null)
  const menuTab = tabs.find((tb) => tb.id === menuId)
  // 菜单指着的标签被关掉：菜单跟着关，不然重新打开这个标签时菜单会自己弹出来。
  if (menuOpen && menuTab === undefined) setMenuOpen(false)
  const closeMenu = useCallback(() => setMenuOpen(false), [])
  const openMenu = (id: TabId): void => {
    menuTriggerRef.current = elementOf(id)
    setMenuId(id)
    setMenuOpen(true)
  }
  const menuItems: PopmenuItem[] =
    menuTab === undefined
      ? []
      : [
          ...(canPin(menuTab.kind)
            ? [
                {
                  kind: 'action' as const,
                  id: 'pin',
                  label: t(menuTab.pinned === true ? 'tabs.unpin' : 'tabs.pin'),
                  onSelect: () =>
                    useTabWorkspace
                      .getState()
                      .updateTab(menuTab.id, { pinned: menuTab.pinned !== true })
                }
              ]
            : []),
          {
            kind: 'action',
            id: 'close',
            label: t('tabs.close'),
            // ⌘W 关的是当前标签；别的标签在标签条上聚焦时按 ⌫ 关。
            shortcutId: menuTab.id === active ? 'tabClose' : 'tabCloseFocused',
            onSelect: () => requestCloseTab(menuTab.id)
          },
          {
            kind: 'action',
            id: 'move-left',
            label: t('tabs.menu.moveLeft'),
            shortcutId: 'tabMove',
            disabled: liveIds.indexOf(menuTab.id) <= 0,
            onSelect: () => moveTab(menuTab.id, -1)
          },
          {
            kind: 'action',
            id: 'move-right',
            label: t('tabs.menu.moveRight'),
            shortcutId: 'tabMove',
            disabled: liveIds.indexOf(menuTab.id) >= liveIds.length - 1,
            onSelect: () => moveTab(menuTab.id, 1)
          },
          {
            kind: 'action',
            id: 'close-others',
            label: t('tabs.menu.closeOthers'),
            disabled: closableTabs(menuTab.id, 'others').length === 0,
            onSelect: () => closeTabs(menuTab.id, 'others')
          },
          {
            kind: 'action',
            id: 'close-right',
            label: t('tabs.menu.closeRight'),
            disabled: closableTabs(menuTab.id, 'right').length === 0,
            onSelect: () => closeTabs(menuTab.id, 'right')
          },
          { kind: 'separator', id: 'sep' },
          {
            kind: 'action',
            id: 'reopen',
            label: t('tabs.menu.reopenClosed'),
            shortcutId: 'tabReopen',
            disabled: !canReopen,
            onSelect: () => reopenClosedTab()
          }
        ]

  const onStripKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const key = stripKeyOf(e.target)
    if (key === null || e.metaKey || e.ctrlKey || e.altKey) return
    const isObjectTab = key !== PLUS_KEY
    const handled = (): void => {
      e.preventDefault()
      // 方向键和删除键在页面上另有用途（日历翻页、审批切换），不再往外传。
      e.stopPropagation()
    }
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      if (!isObjectTab) return
      handled()
      openMenu(key)
      return
    }
    if (isObjectTab && keyboardFocusRef.current && matchesKeymap(e, 'tabMove')) {
      handled()
      // 只在真挪动了时记：没挪动就记下，下一次别处改了标签，焦点会被拉回这里。
      if (moveTab(key, e.key === 'ArrowLeft' ? -1 : 1)) refocusAfterMoveRef.current = key
      return
    }
    if (e.shiftKey || !keyboardFocusRef.current) return
    const at = order.indexOf(key)
    const to =
      e.key === 'ArrowRight'
        ? (at + 1) % order.length
        : e.key === 'ArrowLeft'
          ? (at - 1 + order.length) % order.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? order.length - 1
              : null
    if (to !== null) {
      handled()
      elementOf(order[to])?.focus({ preventScroll: true })
    } else if (isObjectTab && matchesKeymap(e, 'tabCloseFocused')) {
      handled()
      requestCloseTab(key)
    }
  }

  return (
    <>
      <div
        ref={stripRef}
        className="tstrip"
        role="tablist"
        aria-label={t('tabs.strip')}
        onKeyDown={onStripKeyDown}
        onPointerDownCapture={() => {
          keyboardFocusRef.current = false
        }}
        onFocus={(e) => {
          if (e.target !== windowBlurredRef.current)
            keyboardFocusRef.current = lastInputRef.current === 'keyboard'
          windowBlurredRef.current = null
          const key = stripKeyOf(e.target)
          setFocusKey(key)
          if (keyboardFocusRef.current) reveal(key, true)
        }}
        onBlur={(e) => {
          windowBlurredRef.current = document.hasFocus() ? null : e.target
          if (!e.currentTarget.contains(e.relatedTarget)) setFocusKey(null)
        }}
      >
        <div
          className="tstrip-view"
          data-hidden-left={hidden.left || undefined}
          data-hidden-right={hidden.right || undefined}
        >
          <div ref={scrollRef} className="tstrip-scroll" style={NO_DRAG} onScroll={syncHidden}>
            <div
              className="tstrip-tabs"
              // 放不下时滚动范围当场到位，不等新标签的长出动画，才能一次滚到底。
              style={{
                ...REGION_NONE,
                minWidth: overflowing ? TABS_PAD * 2 + n * (tabW + TAB_GAP) - TAB_GAP : undefined
              }}
            >
              {stripW !== null && activeIndex >= 0 && (
                <div
                  className="tstrip-surface"
                  style={{ left: TABS_PAD + activeIndex * (tabW + TAB_GAP), width: tabW }}
                  aria-hidden
                />
              )}
              {/* items 用 store 序：拖拽期间 DOM 不重排，位移全靠 strategy 的 transform。拖到边缘时由
                  dnd-kit 滚动标签条，页面不跟着滚。 */}
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                modifiers={[horizontalOnly]}
                autoScroll={DRAG_SCROLL}
                onDragOver={onTabDragOver}
                onDragEnd={onTabDragEnd}
                onDragCancel={() => setDragOrder(null)}
              >
                <SortableContext items={liveIds} strategy={horizontalListSortingStrategy}>
                  {(stripW === null ? [] : items).map(({ tab, closing, entering }) => (
                    <ObjectTab
                      key={tab.id}
                      tab={tab}
                      width={closing ? 0 : tabW}
                      dragMin={-liveIds.indexOf(tab.id) * (tabW + TAB_GAP)}
                      dragMax={(n - 1 - liveIds.indexOf(tab.id)) * (tabW + TAB_GAP)}
                      closing={closing}
                      entering={entering}
                      selected={!closing && tab.id === active}
                      tabStop={tab.id === tabStop}
                      onActivate={() => {
                        closeMenu()
                        activateTab(tab.id)
                      }}
                      onMenu={() => openMenu(tab.id)}
                      // × 与 ⌘W 同走关闭守卫 —— dirty 草稿标签先激活再弹确认
                      // （守卫路径不动 store ⇒ 不触发关闭动效，「取消」后标签原样在场）。
                      onClose={() => requestCloseTab(tab.id)}
                    />
                  ))}
                </SortableContext>
              </DndContext>
            </div>
          </div>
        </div>
        {/* 「新标签页」（⌘T 的鼠标入口）。滚动区按内容撑开，所以关标签时它随收缩一起左移。 */}
        {showPlus && (
          <HoverTip asChild side="bottom" text={t('tabs.newTab')} shortcut="tabNew">
            <button
              type="button"
              data-strip-key={PLUS_KEY}
              tabIndex={tabStop === PLUS_KEY ? 0 : -1}
              className={`tstrip-plus ${FOCUS_RING}`}
              style={NO_DRAG}
              aria-label={t('tabs.newTab')}
              onClick={() => openSearchTab()}
            >
              <PlusIcon size={14} strokeWidth={2} />
            </button>
          </HoverTip>
        )}
      </div>
      <Popmenu
        open={menuOpen}
        onClose={closeMenu}
        ariaLabel={menuTab?.title || t('tabs.strip')}
        items={menuItems}
        triggerRef={menuTriggerRef}
        align="start"
        portal
        width={240}
      />
    </>
  )
}

interface ObjectTabProps {
  readonly tab: TabDescriptor
  readonly width: number
  /** 拖动时最多往左、往右挪多远：不出第一格和最后一格，否则滚动区会被越拖越宽。 */
  readonly dragMin: number
  readonly dragMax: number
  readonly selected: boolean
  readonly closing: boolean
  readonly entering: boolean
  readonly tabStop: boolean
  readonly onActivate: () => void
  readonly onMenu: () => void
  readonly onClose: () => void
}

function ObjectTab({
  tab,
  width,
  dragMin,
  dragMax,
  selected,
  closing,
  entering,
  tabStop,
  onActivate,
  onMenu,
  onClose
}: ObjectTabProps): React.ReactElement {
  const { t } = useTranslation()
  const reduceMotion = useReducedMotion()
  // 拖拽排序（P5）：整标签即拖柄（标签条上没地方放 grip；8px 起拖阈值保住点击）。
  // 幽灵 disabled（它的 id 已不在 SortableContext items 里）。attributes 有意不铺 ——
  // 它带 role="button" / aria-roledescription，会覆盖 role="tab"；键盘拖拽本批不做。
  const { setNodeRef, listeners, isDragging, transform, transition } = useSortable({
    id: tab.id,
    disabled: closing,
    transition: reduceMotion ? null : DRAG_TRANSITION
  })
  // 搜索标签显示正在搜的词，没有在搜时是「新标签页」（不读快照 ⇒ 切语言即时跟）；对象标签
  // deeplink 这类入口先开着空标题，详情加载完由消费方 updateTab 补（store 契约）。
  const searching = useTabSearch((s) =>
    tab.kind === 'search' && !isCommandQuery(s.query) ? s.query.trim() : ''
  )
  const title =
    tab.kind === 'search'
      ? searching || t('tabs.searchTitle')
      : tab.kind === 'browser'
        ? tab.title || t('tabs.browserTitle')
        : tab.title === ''
          ? t('tabs.untitled')
          : tab.title
  // 改动点（accent）与锁定点（琥珀）互斥，dirty 优先 —— dirty 必带 draft ⇒ 必 locked，
  // 两个点一起画只是噪音（dogfood 波3）。dirty 位直读快照原始字段，与关闭守卫同判据。
  // 文件的草稿不在标签上，锁着就是有草稿。
  const dirty =
    tab.kind === 'file'
      ? tab.locked
      : tab.kind === 'email' && (tab.draft as { dirty?: unknown } | undefined)?.dirty === true
  const pinned = tab.pinned === true
  const pinButton = (
    <HoverTip asChild side="bottom" text={t(pinned ? 'tabs.unpin' : 'tabs.pin')}>
      <button
        type="button"
        className={`ttab-pin${pinned ? '' : ' ttab-pin-over'}`}
        aria-label={t(pinned ? 'tabs.unpin' : 'tabs.pin')}
        aria-pressed={pinned}
        tabIndex={-1}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          useTabWorkspace.getState().updateTab(tab.id, { pinned: !pinned })
        }}
      >
        <Pin size={12} fill={pinned ? 'currentColor' : 'none'} />
      </button>
    </HoverTip>
  )
  return (
    <div
      ref={setNodeRef}
      // 幽灵退出可交互序列（不是 tab、不进 a11y 树、不可聚焦）；pointer-events 由
      // .ttab-closing 关掉，onClick 兜底也打不中（activateTab 对不存在的 id no-op）。
      {...(closing
        ? { 'aria-hidden': true as const }
        : {
            role: 'tab',
            'aria-selected': selected,
            tabIndex: tabStop ? 0 : -1,
            'data-strip-key': tab.id,
            onContextMenu: (e: React.MouseEvent) => {
              e.preventDefault()
              onMenu()
            },
            // 中键关标签。按下时拦一下，否则 Windows 会进入自动滚动。
            onMouseDown: (e: React.MouseEvent) => {
              if (e.button === 1) e.preventDefault()
            },
            onAuxClick: (e: React.MouseEvent) => {
              if (e.button === 1) onClose()
            }
          })}
      {...(closing ? undefined : listeners)}
      className={`ttab ${FOCUS_RING}${closing ? ' ttab-closing' : ''}${entering ? ' ttab-enter' : ''}${
        isDragging ? ' ttab-dragging' : ''
      }`}
      // transform/transition 只在拖拽/落位期间由 dnd-kit 给值（平时 undefined ⇒
      // authored CSS 的过渡照常）。Translate 不取 scale —— 标签等宽，scaleX 恒 1。
      style={{
        width,
        transform: CSS.Translate.toString(
          isDragging && transform !== null
            ? { ...transform, x: Math.max(dragMin, Math.min(dragMax, transform.x)) }
            : transform
        ),
        transition
      }}
      onClick={onActivate}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onActivate()
        }
      }}
    >
      {/* kind icon = 所属域的脸（registry 单源，不为标签另造 glyph）；搜索标签没有域，
          用放大镜（与页面 slogo / ⌘K 钮同一枚）。 */}
      {tab.kind === 'search' ? (
        <SearchIcon />
      ) : tab.kind === 'browser' ? (
        <Globe size={13} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
      ) : (
        NAV_DOMAINS[TAB_KIND_DOMAIN[tab.kind]].icon()
      )}
      {/* 标签宽度有限，悬停标题看全名；标签本身不挂 title，免得和 × 的提示叠在一起。 */}
      <span className="ttab-title" title={title}>
        {title}
      </span>
      {canPin(tab.kind) && pinned ? (
        pinButton
      ) : dirty ? (
        <span className="ttab-dirty" title={t('tabs.dirty')} />
      ) : tab.locked ? (
        <span className="ttab-lock" title={t('tabs.locked')} />
      ) : null}
      {canPin(tab.kind) && !pinned && width >= PIN_ON_HOVER_MIN && pinButton}
      <HoverTip
        asChild
        side="bottom"
        text={t('tabs.close')}
        // ⌘W 关的是当前标签，只在这一个上标出来。
        shortcut={selected ? 'tabClose' : undefined}
      >
        <button
          type="button"
          className="ttab-close"
          aria-label={t('tabs.close')}
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation()
            onClose()
          }}
        >
          <XIcon size={10} strokeWidth={2.4} />
        </button>
      </HoverTip>
    </div>
  )
}
