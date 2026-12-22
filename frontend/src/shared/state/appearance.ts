// Three-state theme + 9-swatch accent (DESIGN.md §17 + §2.7).
// REVIEW-LOG C-06 fix: op-id + rAF coalescing so manual setThemeMode and OS
// prefers-color-scheme change never both commit to DOM in the same frame.

import { create } from 'zustand'

import { onIpcEvent, sendIpc } from '@shared/ipc/client'
import { DEFAULT_APP_ICON, isAppIconId, type AppIconId } from '@shared/lib/appIcons'

export type ThemeMode = 'system' | 'dark' | 'light'
export type AccentId =
  | 'coral'
  | 'cobalt'
  | 'teal'
  | 'rose'
  | 'slate'
  | 'olive'
  | 'amber'
  | 'emerald'
  | 'violet'
// 外壳（顶栏、导轨）的材质。内容板和浮层始终不透明，不受它影响。
//   frosted (默认): 外壳半透明，透出系统模糊；没有系统模糊的平台按 solid 画
//   solid:          外壳不透明，关掉系统模糊
export type SurfaceStyle = 'frosted' | 'solid'

// 邮件正文外观 (字体族 / 字号 / 行高) — 跟 theme/accent/surface 平行的用户可调
// 维度, 仅作用于 EmailBodyFrame 的 sandboxed iframe 正文 (不影响 UI chrome /
// 列表 / 设置面板)。EmailBodyFrame 直接 read store 插值进 BODY_CSS, 无需像
// theme/accent 那样 apply 到主文档 DOM。
export type BodyFont = 'system' | 'serif' | 'mono'

/** 正文字号 px 安全范围 (clamp 防 localStorage 被手改成离谱值)。默认 14 = 现状。 */
export const BODY_FONT_SIZE_MIN = 12
export const BODY_FONT_SIZE_MAX = 20
/** 正文行高安全范围。默认 1.15 (用户偏好: 紧凑, 取代旧硬编码 1.7)。 */
export const BODY_LINE_HEIGHT_MIN = 1.1
export const BODY_LINE_HEIGHT_MAX = 2.2
export const BODY_FONT_SIZE_DEFAULT = 14
export const BODY_LINE_HEIGHT_DEFAULT = 1.15
/** 撰写行距默认值 —— composer 编辑区 CSS 变量 (`--ma-compose-lh`) 与出站 HTML 的
 *  `line-height` 内联样式同源, 所见即所得。取值范围沿用 BODY_LINE_HEIGHT_MIN/MAX。
 *  🔴 与阅读行距 (BODY_LINE_HEIGHT_DEFAULT=1.15) 是两个独立维度: 阅读行距只作用于
 *  EmailBodyFrame 的 iframe, 撰写行距会随邮件发出去 (收件端看到的就是这个值)。 */
export const COMPOSE_LINE_HEIGHT_DEFAULT = 1.5

interface AppearanceStore {
  themeMode: ThemeMode
  resolvedTheme: 'dark' | 'light'
  accent: AccentId
  surface: SurfaceStyle
  appIcon: AppIconId
  bodyFont: BodyFont
  bodyFontSize: number
  bodyLineHeight: number
  composeLineHeight: number
  setThemeMode(next: ThemeMode): void
  setAccent(next: AccentId): void
  setSurface(next: SurfaceStyle): void
  setAppIcon(next: AppIconId): void
  setBodyFont(next: BodyFont): void
  setBodyFontSize(next: number): void
  setBodyLineHeight(next: number): void
  setComposeLineHeight(next: number): void
}

const THEME_KEY = 'mailagent.themeMode'
const ACCENT_KEY = 'mailagent.accent'
const SURFACE_KEY = 'mailagent.surface'
const APP_ICON_KEY = 'mailagent.appIcon'
const BODY_FONT_KEY = 'mailagent.bodyFont'
const BODY_FONT_SIZE_KEY = 'mailagent.bodyFontSize'
const BODY_LINE_HEIGHT_KEY = 'mailagent.bodyLineHeight'
const COMPOSE_LINE_HEIGHT_KEY = 'mailagent.composeLineHeight'

function clampNum(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n))
}

function readTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (v === 'system' || v === 'dark' || v === 'light') return v
  } catch {
    /* localStorage may throw in privacy modes */
  }
  return 'system'
}

function readAccent(): AccentId {
  try {
    const v = localStorage.getItem(ACCENT_KEY)
    if (
      v === 'coral' ||
      v === 'cobalt' ||
      v === 'teal' ||
      v === 'rose' ||
      v === 'slate' ||
      v === 'olive' ||
      v === 'amber' ||
      v === 'emerald' ||
      v === 'violet'
    ) {
      return v
    }
  } catch {
    /* ignore */
  }
  return 'coral'
}

function readSurface(): SurfaceStyle {
  try {
    const v = localStorage.getItem(SURFACE_KEY)
    if (v === 'frosted' || v === 'solid') return v
    if (v === 'liquid') return 'frosted' // v1 存量迁移 (主题 v2 删液态档)
  } catch {
    /* ignore */
  }
  return 'frosted'
}

function readAppIcon(): AppIconId {
  try {
    const v = localStorage.getItem(APP_ICON_KEY)
    if (isAppIconId(v)) return v
  } catch {
    /* ignore */
  }
  return DEFAULT_APP_ICON
}

function readBodyFont(): BodyFont {
  try {
    const v = localStorage.getItem(BODY_FONT_KEY)
    if (v === 'system' || v === 'serif' || v === 'mono') return v
  } catch {
    /* ignore */
  }
  return 'system'
}

function readBodyFontSize(): number {
  try {
    const v = Number(localStorage.getItem(BODY_FONT_SIZE_KEY))
    if (Number.isFinite(v) && v > 0) {
      return clampNum(Math.round(v), BODY_FONT_SIZE_MIN, BODY_FONT_SIZE_MAX)
    }
  } catch {
    /* ignore */
  }
  return BODY_FONT_SIZE_DEFAULT
}

function readBodyLineHeight(): number {
  try {
    const v = Number(localStorage.getItem(BODY_LINE_HEIGHT_KEY))
    if (Number.isFinite(v) && v > 0) {
      return clampNum(v, BODY_LINE_HEIGHT_MIN, BODY_LINE_HEIGHT_MAX)
    }
  } catch {
    /* ignore */
  }
  return BODY_LINE_HEIGHT_DEFAULT
}

function readComposeLineHeight(): number {
  try {
    const v = Number(localStorage.getItem(COMPOSE_LINE_HEIGHT_KEY))
    if (Number.isFinite(v) && v > 0) {
      return clampNum(v, BODY_LINE_HEIGHT_MIN, BODY_LINE_HEIGHT_MAX)
    }
  } catch {
    /* ignore */
  }
  return COMPOSE_LINE_HEIGHT_DEFAULT
}

function readResolved(themeMode: ThemeMode): 'dark' | 'light' {
  if (themeMode !== 'system') return themeMode
  if (typeof window === 'undefined') return 'dark'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

const initialTheme = readTheme()

export const useAppearance = create<AppearanceStore>((set) => ({
  themeMode: initialTheme,
  resolvedTheme: readResolved(initialTheme),
  accent: readAccent(),
  surface: readSurface(),
  appIcon: readAppIcon(),
  bodyFont: readBodyFont(),
  bodyFontSize: readBodyFontSize(),
  bodyLineHeight: readBodyLineHeight(),
  composeLineHeight: readComposeLineHeight(),
  setThemeMode(next) {
    try {
      localStorage.setItem(THEME_KEY, next)
    } catch {
      /* ignore */
    }
    set({ themeMode: next })
    applyResolvedTheme()
  },
  setAccent(next) {
    try {
      localStorage.setItem(ACCENT_KEY, next)
    } catch {
      /* ignore */
    }
    set({ accent: next })
    applyAccent(next)
  },
  setSurface(next) {
    try {
      localStorage.setItem(SURFACE_KEY, next)
    } catch {
      /* ignore */
    }
    set({ surface: next })
    applySurface(next)
  },
  setAppIcon(next) {
    try {
      localStorage.setItem(APP_ICON_KEY, next)
    } catch {
      /* ignore */
    }
    set({ appIcon: next })
    sendIpc('appearance:appIcon', next)
  },
  setBodyFont(next) {
    try {
      localStorage.setItem(BODY_FONT_KEY, next)
    } catch {
      /* ignore */
    }
    set({ bodyFont: next })
  },
  setBodyFontSize(next) {
    const v = clampNum(Math.round(next), BODY_FONT_SIZE_MIN, BODY_FONT_SIZE_MAX)
    try {
      localStorage.setItem(BODY_FONT_SIZE_KEY, String(v))
    } catch {
      /* ignore */
    }
    set({ bodyFontSize: v })
  },
  setBodyLineHeight(next) {
    const v = clampNum(next, BODY_LINE_HEIGHT_MIN, BODY_LINE_HEIGHT_MAX)
    try {
      localStorage.setItem(BODY_LINE_HEIGHT_KEY, String(v))
    } catch {
      /* ignore */
    }
    set({ bodyLineHeight: v })
  },
  setComposeLineHeight(next) {
    const v = clampNum(next, BODY_LINE_HEIGHT_MIN, BODY_LINE_HEIGHT_MAX)
    try {
      localStorage.setItem(COMPOSE_LINE_HEIGHT_KEY, String(v))
    } catch {
      /* ignore */
    }
    set({ composeLineHeight: v })
  }
}))

// REVIEW-LOG C-06: op-id + rAF guard. Multiple rapid triggers collapse to last.
let opCounter = 0

export function applyResolvedTheme(): void {
  const myOp = ++opCounter
  requestAnimationFrame(() => {
    if (myOp !== opCounter) return
    const { themeMode } = useAppearance.getState()
    const resolved: 'dark' | 'light' = readResolved(themeMode)
    const root = document.documentElement
    const previousResolved = useAppearance.getState().resolvedTheme

    const commitTheme = (): void => {
      root.setAttribute('data-theme', resolved)
      root.classList.toggle('dark', resolved === 'dark')
      useAppearance.setState({ resolvedTheme: resolved })
      sendIpc('appearance:theme', resolved)
      sendIpc('appearance:nativeTheme', themeMode)
    }

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (previousResolved === resolved || reduceMotion || !('startViewTransition' in document)) {
      commitTheme()
      return
    }

    root.dataset.themeVt = 'circle-blur'
    const transition = document.startViewTransition(commitTheme)
    void transition.finished.finally(() => {
      delete root.dataset.themeVt
    })
  })
}

export function applyAccent(accent: AccentId): void {
  const root = document.documentElement
  if (accent === 'coral') root.removeAttribute('data-accent')
  else root.setAttribute('data-accent', accent)
  sendIpc('appearance:accent', accent)
}

export function applySurface(surface: SurfaceStyle): void {
  const root = document.documentElement
  if (surface === 'frosted') root.removeAttribute('data-surface')
  else root.setAttribute('data-surface', surface)
  // 主题 v2 — 联动原生材质 (solid=关 vibrancy)。main 的 registerSurfaceIpc
  // 处理后回写 appearance:vibrancyState → data-vib (见 bootAppearance)。
  // web build / 测试环境 electron 缺位 → no-op。
  sendIpc('appearance:surface', surface)
}

// Boot: register OS-change listener once. Caller should also call
// applyResolvedTheme() once after mount to commit initial state (the inline
// bootstrap in index.html already set the DOM before paint — this just keeps
// the zustand store in sync).
export function bootAppearance(): void {
  applyResolvedTheme()
  applyAccent(useAppearance.getState().accent)
  applySurface(useAppearance.getState().surface)
  sendIpc('appearance:appIcon', useAppearance.getState().appIcon)
  if (typeof window === 'undefined') return
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  mq.addEventListener('change', () => {
    if (useAppearance.getState().themeMode === 'system') applyResolvedTheme()
  })
  // 主题 v2 — 主进程回写: 原生 vibrancy 是否生效 (macOS/Win11 frosted=on;
  // solid / Linux / Win10 = off)。CSS 以 :root[data-vib='off'] 切到
  // 不透明的外壳底色。App 生命周期单订阅, 不退订 (同窗口共存亡);
  // 注册发生在 applySurface() 发出请求之后、main 异步回包到达之前, 不丢首包。
  onIpcEvent('appearance:vibrancyState', (active) => {
    document.documentElement.setAttribute('data-vib', active ? 'on' : 'off')
  })
}
