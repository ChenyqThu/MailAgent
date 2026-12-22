// 折叠态 peek 浮层（task 09-01-sidebar-fluid-optimization，design.md §3「全域 peek」）。
//
// Sidebar 在折叠态 hover / 聚焦导轨格 150ms 后把 `peekDomain` 写进 store，本组件挂载；
// 离开导轨与浮层 300ms 后 Sidebar 清掉它，本组件卸载。这里只管：
//   · 几何与材质（index.css `.nav-peek` = fixed 脱流 + .glass-pop；宽 = 该域记忆宽 px）；
//   · 内容分派：nav 域 = `DomainPanel` 的 peek 变体；page 域 = 八个 lazy 清单
//     （同一组件或只读投影，走各域 react-query 缓存 —— 访问过零请求，没访问过先骨架）；
//   · 关闭时机：Esc / 路由变化（DomainPanel 行点击导航后）/ page 清单显式 onNavigate。
// 🔴 不改 --app-nav-w：浮层脱流，左列边界纹丝不动。

import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useRouterState } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import {
  NAV_DOMAINS,
  navDomainLabel,
  type NavDomain,
  type NavEntry
} from '@shared/navigation/registry'

import { DomainPanel } from './DomainPanel'
import { PeekSkeleton, type PeekListProps } from './peek/PeekChrome'

type PeekList = React.LazyExoticComponent<(props: PeekListProps) => React.ReactElement>

/** page 域 → 懒加载清单（事项页 chunk 591KB，别拖进壳的首包）。 */
const PAGE_LISTS: Partial<Record<NavDomain, PeekList>> = {
  mail: lazy(() => import('./peek/MailPeekList')),
  tasks: lazy(() => import('./peek/TasksPeekList')),
  matters: lazy(() => import('./peek/MattersPeekList')),
  contacts: lazy(() => import('./peek/ContactsPeekList')),
  chats: lazy(() => import('./peek/ChatsPeekList')),
  agents: lazy(() => import('./peek/TeamPeekList')),
  reports: lazy(() => import('./peek/ReportsPeekList')),
  library: lazy(() => import('./peek/LibraryPeekList')),
  teams: lazy(() => import('./peek/TeamsPeekList'))
}

export interface NavPeekProps {
  domain: NavDomain
  /** 该域记忆的第二列宽（px）—— 折叠态 --app-second-w 是 0，不能读它。 */
  width: number
  entries: readonly NavEntry[]
  onEntryClick(entry: NavEntry): void
  onEntryHover(entry: NavEntry): void
  onClose(): void
  /** 指针或焦点进入浮层：取消关闭。 */
  onPointerEnter(): void
  /** 指针或焦点离开浮层：排关闭（焦点回到导轨格时由格自己取消）。 */
  onPointerLeave(): void
  /** 从导轨格按 → 打开的：挂上后把焦点移进来，然后调 onAutoFocused。默认 false（指针悬停打开）。 */
  autoFocus?: boolean
  onAutoFocused?: () => void
}

export function NavPeek({
  domain,
  width,
  entries,
  onEntryClick,
  onEntryHover,
  onClose,
  onPointerEnter,
  onPointerLeave,
  autoFocus = false,
  onAutoFocused
}: NavPeekProps): React.ReactElement {
  const { t } = useTranslation()
  const rootRef = useRef<HTMLDivElement>(null)
  // 入场：挂载后下一帧翻 data-open，让 opacity / translate 过渡跑起来。
  const [entered, setEntered] = useState(false)
  useEffect(() => {
    const id = requestAnimationFrame(() => setEntered(true))
    return () => cancelAnimationFrame(id)
  }, [])

  // 键盘进入：焦点给第一个可点的行；清单还在懒加载时先给浮层本身，Tab 再往里走。
  useEffect(() => {
    if (!autoFocus) return
    const root = rootRef.current
    const first = root?.querySelector<HTMLElement>(
      '.nav-peek-body :is(a[href], button:not([disabled]), [tabindex="0"])'
    )
    ;(first ?? root)?.focus()
    onAutoFocused?.()
  }, [autoFocus, onAutoFocused])

  // Esc 关。焦点在浮层里时还给导轨上的这一格，免得掉到 body 上。
  // 先还焦点再关：格拿到焦点时 peek 还开着，不会再排一次打开。
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (rootRef.current?.contains(document.activeElement) === true) {
          document
            .querySelector<HTMLElement>(`[data-nav-rail] .nav-rail-cell[data-domain="${domain}"]`)
            ?.focus()
        }
        onClose()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, domain])

  // 路由变了（DomainPanel 行 / 设置 tab 行导航）→ 关。首次挂载那一拍不算。
  const href = useRouterState({ select: (s) => s.location.href })
  const [hrefAtMount] = useState(href)
  useEffect(() => {
    if (href !== hrefAtMount) onClose()
  }, [href, hrefAtMount, onClose])

  const second = NAV_DOMAINS[domain].second
  const PageList = PAGE_LISTS[domain]

  return (
    <div
      ref={rootRef}
      className="nav-peek glass-pop outline-none"
      data-nav-peek={domain}
      data-open={entered ? 'true' : 'false'}
      role="dialog"
      aria-label={t('nav.peekTitle', { domain: navDomainLabel(domain, t) })}
      tabIndex={-1}
      style={{ width }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onFocus={onPointerEnter}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onPointerLeave()
      }}
    >
      <div className="nav-peek-body">
        {second === 'nav' || PageList === undefined ? (
          <DomainPanel
            domain={domain}
            entries={entries}
            onEntryClick={onEntryClick}
            onEntryHover={onEntryHover}
            peek
          />
        ) : (
          <Suspense fallback={<PeekSkeleton />}>
            <PageList onNavigate={onClose} />
          </Suspense>
        )}
      </div>
    </div>
  )
}
