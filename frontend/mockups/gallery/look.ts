// 顶部开关的状态。写在地址里，刷新和截图都能回到同一个样子。

export const ACCENTS = [
  ['coral', '陶土'],
  ['cobalt', '钴蓝'],
  ['teal', '青绿'],
  ['rose', '玫红'],
  ['slate', '石板灰'],
  ['olive', '橄榄'],
  ['amber', '琥珀'],
  ['emerald', '翡翠'],
  ['violet', '紫罗兰']
] as const

export type Accent = (typeof ACCENTS)[number][0]

export interface Settings {
  theme: 'light' | 'dark'
  accent: Accent
  reduce: boolean
}

const params = new URLSearchParams(location.search)

export const initial: Settings = {
  theme: params.get('theme') === 'dark' ? 'dark' : 'light',
  accent: ACCENTS.find(([id]) => id === params.get('accent'))?.[0] ?? 'coral',
  reduce: params.get('reduce') === '1'
}

/** 陈列页把真实的弹窗、菜单放进小窗口里显示，值是要显示的那一个。 */
export const frame = params.get('frame')

export function query(s: Settings, extra: Record<string, string> = {}): string {
  return `?${new URLSearchParams({
    theme: s.theme,
    accent: s.accent,
    ...(s.reduce ? { reduce: '1' } : {}),
    ...extra
  })}`
}

export function apply(s: Settings): void {
  const root = document.documentElement
  root.dataset.theme = s.theme
  root.classList.toggle('dark', s.theme === 'dark')
  root.dataset.accent = s.accent
  if (s.reduce) root.dataset.reduce = '1'
}

// 组件用 matchMedia 判断减少动效。必须在它们第一次渲染之前换掉，所以切换这一项会刷新页面。
if (initial.reduce) {
  const real = window.matchMedia.bind(window)
  window.matchMedia = (q) =>
    real(
      q
        .replace('(prefers-reduced-motion: reduce)', 'all')
        .replace('(prefers-reduced-motion)', 'all')
    )
}
apply(initial)
if (frame) document.documentElement.dataset.frame = ''
