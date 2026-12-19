// 实验台状态：调参覆写值 + 外壳设置。
//
// - values 只存「覆写」：键不在表里 = 用默认值。重置 = 删键。这样默认值始终只有一个来源
//   （tokens.ts 的定义 / 场景 tokens.ts 的 defineKnobs），存储里不会留一份过期的默认。
// - 持久化：localStorage（读写都 try/catch，沙箱里可能不可用）+ 托管环境的 hot snapshot。

import { create } from 'zustand'

import { registerHotSnapshot } from './hot'

export const SPEEDS = [1, 0.5, 0.25, 0.1] as const
export type LabSpeed = (typeof SPEEDS)[number]

export type ReducedMode = 'system' | 'on' | 'off'
export type ThemeName = 'dark' | 'light'

export const ACCENTS = [
  { id: 'coral', label: '珊瑚' },
  { id: 'cobalt', label: '钴蓝' },
  { id: 'teal', label: '青绿' },
  { id: 'rose', label: '玫瑰' },
  { id: 'slate', label: '石板' },
  { id: 'olive', label: '橄榄' },
  { id: 'amber', label: '琥珀' },
  { id: 'emerald', label: '翡翠' },
  { id: 'violet', label: '紫罗兰' }
] as const
export type AccentName = (typeof ACCENTS)[number]['id']

export type PanelTab = 'params' | 'export'

export interface LabUi {
  theme: ThemeName
  accent: AccentName
  reducedMode: ReducedMode
  speed: LabSpeed
  panelOpen: boolean
  /**
   * 用户是否手动开关过调参面板。没有手动选择过时，每次启动按窗口宽度决定默认开合
   * （≥ 1360 px 才默认打开），避免首次访问就把舞台挤窄；选择过之后以用户的选择为准。
   */
  panelTouched: boolean
  panelTab: PanelTab
  /** 上次打开的场景（地址栏没有 #id 时用） */
  scene: string | null
}

export interface LabSnapshot {
  v: 1
  values: Record<string, number>
  ui: LabUi
}

interface LabState extends LabSnapshot {
  /** 「调参」入口请求面板滚到某一组；nonce 让同一组可以重复触发 */
  focus: { group: string; nonce: number } | null
  setValue(key: string, value: number): void
  resetKeys(keys: readonly string[]): void
  resetAll(): void
  setUi(patch: Partial<LabUi>): void
  /** 用户手动开关调参面板：记下选择，之后不再按窗口宽度推断 */
  setPanel(open: boolean): void
  focusGroup(group: string): void
}

export const DEFAULT_UI: LabUi = {
  theme: 'dark',
  accent: 'coral',
  reducedMode: 'system',
  speed: 1,
  panelOpen: true,
  panelTouched: false,
  panelTab: 'params',
  scene: null
}

/** 窗口至少这么宽，首次访问才默认打开调参面板（三列布局从 1280 起，留出舞台宽度） */
export const PANEL_DEFAULT_OPEN_MIN_WIDTH = 1360

function defaultPanelOpen(): boolean {
  try {
    return window.innerWidth >= PANEL_DEFAULT_OPEN_MIN_WIDTH
  } catch {
    return true
  }
}

const STORAGE_KEY = 'matters-motion.lab.v1'

export const useLabStore = create<LabState>()((set) => ({
  v: 1,
  values: {},
  ui: DEFAULT_UI,
  focus: null,
  setValue: (key, value) => {
    if (!Number.isFinite(value)) return
    set((s) => ({ values: { ...s.values, [key]: value } }))
  },
  resetKeys: (keys) =>
    set((s) => {
      const next = { ...s.values }
      for (const k of keys) delete next[k]
      return { values: next }
    }),
  resetAll: () => set({ values: {} }),
  setUi: (patch) => set((s) => ({ ui: { ...s.ui, ...patch } })),
  setPanel: (open) => set((s) => ({ ui: { ...s.ui, panelOpen: open, panelTouched: true } })),
  focusGroup: (group) =>
    set((s) => ({
      focus: { group, nonce: (s.focus?.nonce ?? 0) + 1 },
      ui: { ...s.ui, panelOpen: true, panelTab: 'params' }
    }))
}))

// ── 读入与校验 ───────────────────────────────────────────────────────────

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function sanitizeValues(v: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!isRecord(v)) return out
  for (const [k, n] of Object.entries(v)) {
    if (typeof n === 'number' && Number.isFinite(n)) out[k] = n
  }
  return out
}

function sanitizeUi(v: unknown): Partial<LabUi> {
  if (!isRecord(v)) return {}
  const out: Partial<LabUi> = {}
  if (v.theme === 'dark' || v.theme === 'light') out.theme = v.theme
  if (ACCENTS.some((a) => a.id === v.accent)) out.accent = v.accent as AccentName
  if (v.reducedMode === 'system' || v.reducedMode === 'on' || v.reducedMode === 'off')
    out.reducedMode = v.reducedMode
  if ((SPEEDS as readonly unknown[]).includes(v.speed)) out.speed = v.speed as LabSpeed
  if (typeof v.panelOpen === 'boolean') out.panelOpen = v.panelOpen
  if (typeof v.panelTouched === 'boolean') out.panelTouched = v.panelTouched
  if (v.panelTab === 'params' || v.panelTab === 'export') out.panelTab = v.panelTab
  if (typeof v.scene === 'string' && /^[a-z0-9-]+$/i.test(v.scene)) out.scene = v.scene
  return out
}

function readLocal(): unknown {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as unknown) : null
  } catch {
    return null
  }
}

function writeLocal(snapshot: LabSnapshot): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
  } catch {
    // 沙箱里 localStorage 可能抛异常；页面照常工作，只是不持久化
  }
}

export function getLabSnapshot(): LabSnapshot {
  const s = useLabStore.getState()
  return { v: 1, values: { ...s.values }, ui: { ...s.ui } }
}

/**
 * 启动时调用一次：localStorage 打底，托管环境 hot data（更新鲜）覆盖其上；
 * 然后开始持久化并注册 hot snapshot。
 */
export function initLabStore(hotData: unknown): void {
  const local = readLocal()
  const fromLocal = isRecord(local) ? local : {}
  const fromHot = isRecord(hotData) ? hotData : {}
  const values = { ...sanitizeValues(fromLocal.values), ...sanitizeValues(fromHot.values) }
  const stored = { ...sanitizeUi(fromLocal.ui), ...sanitizeUi(fromHot.ui) }
  const ui: LabUi = { ...DEFAULT_UI, ...stored }
  // 面板开合：用户选择过就照旧；没有选择过（含窄窗口下按宽度推出的值）按当前窗口宽度决定。
  // 旧版快照没有 panelTouched 字段，其中的 false 一定是用户手动收起的。
  const explicit =
    stored.panelTouched === true || (stored.panelTouched === undefined && stored.panelOpen === false)
  if (!explicit) ui.panelOpen = defaultPanelOpen()
  useLabStore.setState({ values, ui })

  let timer: number | undefined
  useLabStore.subscribe((state, prev) => {
    if (state.values === prev.values && state.ui === prev.ui) return
    window.clearTimeout(timer)
    timer = window.setTimeout(() => writeLocal(getLabSnapshot()), 120)
  })
  // 拖完滑杆立刻刷新时，防抖还没落盘：离开页面前补写一次。
  window.addEventListener('pagehide', () => writeLocal(getLabSnapshot()))
  registerHotSnapshot(getLabSnapshot)
}
