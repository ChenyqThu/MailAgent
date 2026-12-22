// nav shell store（task 09-01-sidebar-fluid-optimization，owner 拍板 A′+C 混合）。
//
// 08-27 修正批把「二级栏折叠」整链删掉（二级栏恒固定 392）；本批按域记忆重新引入：
//   - 每个域各记一份 `{ collapsed, width }`（C：切域回放该域的记忆，左列边界会变，
//     变化由 index.css 的 `@property` 变量过渡消化 —— 见 nav shell 段头注释）；
//   - 折叠 / hover peek / 拖宽 / `[` `]` / 抽屉这些机制全域共享（A′）。
//
// 🔴 `--app-nav-w` / `--app-second-w` 的**唯一写入点**是本文件的 `applyNavWidthVars`：
// 顶栏左段、DomainPanel、六个 page 域的清单列、`#batch-bar.floating` 全部只读这两个
// 变量。别在组件里 setProperty（闸：tests/shared/nav-shell.test.ts 源码文本断言）。
//
// 持久化键 `mailagent.nav.domainPrefs`（JSON map）。老键 `mailagent.nav.panelCollapsed`
// 是单个布尔（全域一份），语义已换 —— 有意不迁，全员从「每域展开 336」重新开始。
// 跨窗同步走 `storage` 事件（同 group-collapse / pinned-folders 范式）。
//
// 收起分两级：当前主菜单有列表就收列表（按域记忆），没有列表就隐藏主菜单本身（全局一份，
// `mailagent.nav.railHidden`）。「有没有列表」由 Sidebar 按 registry 判断后经 setDomain 告知：
// domain 为 null 就是没有列表。

import { create } from 'zustand'

// 只引类型：本模块是叶子 store，运行时不依赖 registry。
import type { NavDomain } from '@shared/navigation/registry'

export const RAIL_W = 56
export const SECOND_W_DEFAULT = 336
export const SECOND_W_MIN = 280
export const SECOND_W_MAX = 420
/** 抽屉态（远程 web <768）顶栏左段只剩汉堡钮。 */
export const DRAWER_TOPBAR_W = 44

const KEY = 'mailagent.nav.domainPrefs'
const RAIL_KEY = 'mailagent.nav.railHidden'

export interface DomainNavPref {
  collapsed: boolean
  width: number
}

/** 'fixed' = 桌面常驻左列；'drawer' = 远程 web <768 的 off-canvas 抽屉。 */
export type NavShellMode = 'fixed' | 'drawer'

type Prefs = Partial<Record<NavDomain, DomainNavPref>>

export function clampSecondWidth(px: number): number {
  if (!Number.isFinite(px)) return SECOND_W_DEFAULT
  return Math.min(SECOND_W_MAX, Math.max(SECOND_W_MIN, Math.round(px)))
}

/** 某域的记忆；没记过 = 展开 336（与 v2.31.1 逐像素一致）。 */
export function domainPref(prefs: Prefs, domain: NavDomain): DomainNavPref {
  return prefs[domain] ?? { collapsed: false, width: SECOND_W_DEFAULT }
}

function readPrefs(): Prefs {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const out: Prefs = {}
    for (const [domain, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue
      const v = value as { collapsed?: unknown; width?: unknown }
      out[domain as NavDomain] = {
        collapsed: v.collapsed === true,
        width: typeof v.width === 'number' ? clampSecondWidth(v.width) : SECOND_W_DEFAULT
      }
    }
    return out
  } catch {
    return {}
  }
}

function writePrefs(prefs: Prefs): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(KEY, JSON.stringify(prefs))
  } catch {
    /* quota / private mode — state stays in memory. */
  }
}

function readRailHidden(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(RAIL_KEY) === '1'
  } catch {
    return false
  }
}

function writeRailHidden(hidden: boolean): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(RAIL_KEY, hidden ? '1' : '0')
  } catch {
    /* quota / private mode — state stays in memory. */
  }
}

/** 当前域在当前形态下的两个宽度（px）。抽屉态：第二列按记忆宽（它在抽屉里可见），
 *  顶栏左段只留汉堡钮。 */
export function navWidths(
  prefs: Prefs,
  domain: NavDomain | null,
  mode: NavShellMode,
  railHidden = false
): { second: number; nav: number } {
  if (mode === 'fixed' && railHidden) return { second: 0, nav: 0 }
  if (domain === null) return { second: 0, nav: mode === 'drawer' ? DRAWER_TOPBAR_W : RAIL_W }
  const pref = domainPref(prefs, domain)
  if (mode === 'drawer') return { second: pref.width, nav: DRAWER_TOPBAR_W }
  const second = pref.collapsed ? 0 : pref.width
  return { second, nav: RAIL_W + second }
}

/** 🔴 唯一写入点。`:root` 的静态声明只是 JS 前的首帧默认值。 */
function applyNavWidthVars({
  prefs,
  domain,
  mode,
  railHidden
}: Pick<NavShellStore, 'prefs' | 'domain' | 'mode' | 'railHidden'>): void {
  if (typeof document === 'undefined') return
  const { second, nav } = navWidths(prefs, domain, mode, railHidden)
  const style = document.documentElement.style
  style.setProperty('--app-second-w', `${second}px`)
  style.setProperty('--app-nav-w', `${nav}px`)
}

function applyDragging(dragging: boolean): void {
  if (typeof document === 'undefined') return
  document.documentElement.toggleAttribute('data-nav-dragging', dragging)
}

interface NavShellStore {
  /** 当前域（Sidebar 按路由写）；null = 当前页面没有列表可收起。 */
  domain: NavDomain | null
  prefs: Prefs
  /** 主菜单是否隐藏。隐藏期间列表也收起，各域自己的记忆不动。 */
  railHidden: boolean
  /** 主菜单隐藏时，指到窗口左边缘或键盘聚焦进去后浮出。 */
  railPeek: boolean
  mode: NavShellMode
  /** 抽屉态是否拉开。 */
  drawerOpen: boolean
  /** 折叠态 hover / 聚焦导轨格后浮出的域；null = 没有 peek。 */
  peekDomain: NavDomain | null
  /** 拖宽进行中（关掉变量过渡，跟手）。 */
  dragging: boolean
  setDomain(domain: NavDomain | null): void
  setMode(mode: NavShellMode): void
  setRailHidden(next: boolean): void
  setRailPeek(next: boolean): void
  toggleCollapsed(domain?: NavDomain): void
  setCollapsed(domain: NavDomain, next: boolean): void
  setWidth(domain: NavDomain, px: number): void
  resetWidth(domain: NavDomain): void
  setDragging(next: boolean): void
  openPeek(domain: NavDomain): void
  closePeek(): void
  setDrawerOpen(next: boolean): void
}

const initialPrefs = readPrefs()
const initialRailHidden = readRailHidden()
applyNavWidthVars({
  prefs: initialPrefs,
  domain: 'mail',
  mode: 'fixed',
  railHidden: initialRailHidden
})

export const useNavShell = create<NavShellStore>((set, get) => {
  /** 写 pref → 持久化 → 若是当前域就同步变量。 */
  const commit = (domain: NavDomain, next: DomainNavPref): void => {
    const prefs: Prefs = { ...get().prefs, [domain]: next }
    writePrefs(prefs)
    set({ prefs })
    if (domain === get().domain) applyNavWidthVars(get())
  }
  return {
    domain: 'mail',
    prefs: initialPrefs,
    railHidden: initialRailHidden,
    railPeek: false,
    mode: 'fixed',
    drawerOpen: false,
    peekDomain: null,
    dragging: false,
    setDomain: (domain) => {
      if (get().domain === domain) return
      // 切域：关 peek、关抽屉，回放该域的记忆。
      set({ domain, peekDomain: null, drawerOpen: false })
      applyNavWidthVars(get())
    },
    setMode: (mode) => {
      if (get().mode === mode) return
      set({ mode, drawerOpen: false, peekDomain: null, railPeek: false })
      applyNavWidthVars(get())
    },
    setRailHidden: (next) => {
      if (get().railHidden === next) return
      writeRailHidden(next)
      set({ railHidden: next, railPeek: false, peekDomain: null })
      applyNavWidthVars(get())
    },
    setRailPeek: (next) => {
      if (get().railPeek === next || (next && !get().railHidden)) return
      set({ railPeek: next })
    },
    toggleCollapsed: (domain) => {
      const target = domain ?? get().domain
      if (target === null) return
      const pref = domainPref(get().prefs, target)
      set({ peekDomain: null })
      commit(target, { ...pref, collapsed: !pref.collapsed })
    },
    setCollapsed: (domain, next) => {
      // 页面里「显示列表」的动作都走这里：主菜单隐藏时列表出不来，先恢复它。
      if (!next) get().setRailHidden(false)
      const pref = domainPref(get().prefs, domain)
      if (pref.collapsed === next) return
      set({ peekDomain: null })
      commit(domain, { ...pref, collapsed: next })
    },
    setWidth: (domain, px) => {
      const pref = domainPref(get().prefs, domain)
      const width = clampSecondWidth(px)
      if (pref.width === width) return
      commit(domain, { ...pref, width })
    },
    resetWidth: (domain) => {
      const pref = domainPref(get().prefs, domain)
      if (pref.width === SECOND_W_DEFAULT) return
      commit(domain, { ...pref, width: SECOND_W_DEFAULT })
    },
    setDragging: (next) => {
      if (get().dragging === next) return
      applyDragging(next)
      set({ dragging: next })
    },
    openPeek: (domain) => {
      if (get().peekDomain === domain) return
      set({ peekDomain: domain })
    },
    closePeek: () => {
      if (get().peekDomain === null) return
      set({ peekDomain: null })
    },
    setDrawerOpen: (next) => {
      if (get().drawerOpen === next) return
      set({ drawerOpen: next, peekDomain: null })
    }
  }
})

// 跨窗同步：另一个渲染窗写了同样的键，这里回灌并重算变量（本窗自己的写入不触发 storage 事件）。
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) useNavShell.setState({ prefs: readPrefs() })
    else if (e.key === RAIL_KEY) {
      useNavShell.setState({ railHidden: readRailHidden(), railPeek: false, peekDomain: null })
    } else return
    applyNavWidthVars(useNavShell.getState())
  })
}

// ── 组件侧只读选择器（选原始值，避免每次 set 都换新对象触发重渲染）────────────────

type ListState = Pick<NavShellStore, 'prefs' | 'domain' | 'mode' | 'railHidden'>

/** 主菜单此刻是不是隐藏着（抽屉态没有隐藏这回事）。 */
function railIsHidden(s: Pick<NavShellStore, 'mode' | 'railHidden'>): boolean {
  return s.mode === 'fixed' && s.railHidden
}

/** 当前页面的列表是否常驻在左列里。 */
function listIsOpen(s: ListState): boolean {
  return s.domain !== null && !railIsHidden(s) && !domainPref(s.prefs, s.domain).collapsed
}

/** 主菜单是否隐藏。 */
export function useNavRailHidden(): boolean {
  return useNavShell(railIsHidden)
}

/** 当前页面第二列是否收起。 */
export function useNavSecondCollapsed(): boolean {
  return useNavShell((s) => !listIsOpen(s))
}

/** 收起按钮此刻的状态：有列表看列表，没有列表看主菜单，抽屉态看抽屉。 */
export function navPanelOpen(s: ListState & Pick<NavShellStore, 'drawerOpen'>): boolean {
  if (s.mode === 'drawer') return s.drawerOpen
  return s.domain === null ? !s.railHidden : listIsOpen(s)
}

export function useNavPanelOpen(): boolean {
  return useNavShell(navPanelOpen)
}

/** 收起按钮、`[` 与 ⌘K 共用：当前主菜单有列表就开合列表，没有列表就开合主菜单。主菜单隐藏时
 *  先恢复它，列表回到这个主菜单自己的记忆。 */
export function toggleNavPanel(): void {
  const s = useNavShell.getState()
  if (s.mode === 'drawer') s.setDrawerOpen(!s.drawerOpen)
  else if (s.railHidden) s.setRailHidden(false)
  else if (s.domain === null) s.setRailHidden(true)
  else s.toggleCollapsed()
}

/** 展开当前页面的列表；主菜单隐藏时一并恢复。 */
export function expandNavList(): void {
  const s = useNavShell.getState()
  if (s.mode === 'drawer') {
    s.setDrawerOpen(true)
    return
  }
  if (s.domain === null) s.setRailHidden(false)
  else s.setCollapsed(s.domain, false)
}

/** 菜单「显示列表」：只管列表，不碰主菜单的隐藏；主菜单隐藏时先恢复它再展开。 */
export function toggleNavList(): void {
  const s = useNavShell.getState()
  if (navPanelOpen(s) && s.domain !== null) s.setCollapsed(s.domain, true)
  else expandNavList()
}

/** 菜单「显示主菜单」与 ⌘K 共用。 */
export function toggleNavRail(): void {
  const s = useNavShell.getState()
  if (s.mode === 'drawer') s.setDrawerOpen(!s.drawerOpen)
  else s.setRailHidden(!s.railHidden)
}

/** 某个具体域的列表是否收起（page 域清单列知道自己属于哪个域，直接问）。 */
export function useDomainCollapsed(domain: NavDomain): boolean {
  return useNavShell((s) => railIsHidden(s) || domainPref(s.prefs, domain).collapsed)
}

export function useDomainWidth(domain: NavDomain): number {
  return useNavShell((s) => domainPref(s.prefs, domain).width)
}

/** test-only：清空记忆并回到默认态。生产代码不要调。 */
export function __resetNavShellForTest(): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(KEY)
      window.localStorage.removeItem(RAIL_KEY)
    } catch {
      /* ignore */
    }
  }
  applyDragging(false)
  useNavShell.setState({
    domain: 'mail',
    prefs: {},
    railHidden: false,
    railPeek: false,
    mode: 'fixed',
    drawerOpen: false,
    peekDomain: null,
    dragging: false
  })
  applyNavWidthVars(useNavShell.getState())
}

export const NAV_SHELL_STORAGE_KEY = KEY
export const NAV_RAIL_STORAGE_KEY = RAIL_KEY
