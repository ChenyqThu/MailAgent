// 主题与强调色：写到 <html> 上，tokens.css 的 :root[data-theme] / :root[data-accent] 接管一切。

import { useEffect, useState } from 'react'

import type { AccentName, ThemeName } from './store'

export function applyTheme(theme: ThemeName, accent: AccentName): void {
  const root = document.documentElement
  root.dataset.theme = theme
  root.classList.toggle('dark', theme === 'dark')
  // coral 是默认强调色：tokens.css 的亮色 coral 规则写在 :not([data-accent]) 与 ='coral' 两处，
  // 显式写 coral 两者都命中。
  root.dataset.accent = accent
  root.style.colorScheme = theme
}

/**
 * 从已加载的样式表里读出每个强调色在当前主题下的 --c-accent，给色板小圆点用。
 * 不重抄 tokens.css 的色值；读不到（样式表跨域等）就返回空表，色板退回只显示名字。
 */
function scanAccentSwatches(theme: ThemeName): Record<string, string> {
  const out: Record<string, string> = {}
  const lightRe = /^:root\[data-theme=['"]light['"]\]\[data-accent=['"]([a-z]+)['"]\]$/
  const darkRe = /^:root\[data-accent=['"]([a-z]+)['"]\]$/
  const visit = (rules: CSSRuleList): void => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) {
        const value = rule.style.getPropertyValue('--c-accent').trim()
        if (!value) continue
        for (const sel of rule.selectorText.split(',').map((x) => x.trim())) {
          const m = (theme === 'light' ? lightRe : darkRe).exec(sel)
          if (m?.[1]) out[m[1]] = value
          else if (theme === 'dark' && sel === ':root') out.coral ??= value
        }
      } else if ('cssRules' in rule) {
        visit((rule as CSSGroupingRule).cssRules)
      }
    }
  }
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      visit(sheet.cssRules)
    } catch {
      // 跨域样式表读不到，跳过
    }
  }
  return out
}

export function useAccentSwatches(theme: ThemeName): Record<string, string> {
  const [swatches, setSwatches] = useState<Record<string, string>>({})
  useEffect(() => {
    setSwatches(scanAccentSwatches(theme))
  }, [theme])
  return swatches
}
