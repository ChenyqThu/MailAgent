// 设置的主区：一次显示一个子页，内容由 SettingsPageContent 给出。
//
// 打开哪一页完全由地址栏决定（`/settings?tab=ai&section=rules&anchor=…`，解析在
// `@shared/lib/settingsPages`），切页的入口在左列 SettingsNav。
//
// 挂载时读一次 .env；各 EnvField 从 store 读，不再单独走 IPC。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useSearch } from '@tanstack/react-router'

import { caps } from '@shared/lib/caps'
import { gsap, useGSAP, DUR } from '@shared/lib/gsap'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Surface } from '@shared/components/ui/Surface'
import { openSettingsPage } from '@shared/navigation/registry'
import { useEnvStore } from '@shared/state/env'
import { useMainBreadcrumb } from '@shared/state/main-breadcrumb'
import { cn } from '@shared/lib/cn'
import {
  resolveSettingsLocation,
  settingsPageForAnchor,
  settingsPageId,
  type SettingsPageId
} from '@shared/lib/settingsPages'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'

import {
  AI_TAB_ANCHOR_SCROLL_MT,
  FOCUS_ANCHOR_EVENT,
  scrollToAnchorWhenReady
} from './aiTabAnchors'
import { PageHeader } from './parts/PageHeader'
import { RestartBanner } from './RestartBanner'
import { SettingsPageContent } from './SettingsPageContent'
import { settingsPageTitleKey, settingsTabLabelKey } from './settingsTabMeta'
import { reachableSettingsPage, useVisibleSettingsPages } from './useSettingsPages'

/** 重启横幅、提示和正文用同一栏宽和左右边距，左边才对得齐。 */
const COLUMN = 'mx-auto w-full max-w-[var(--page-w-text)] px-4 sm:px-6 md:px-8'

/** 左清单右详情的页：自己占满主区、各栏自己滚动，页头也由它们放在分栏上方。 */
const SPLIT_PAGES: ReadonlySet<SettingsPageId> = new Set([
  'connectors/connectors',
  'connectors/tools'
])

export function SettingsShell(): React.ReactElement {
  const { t } = useTranslation()
  const search = useSearch({ strict: false }) as Parameters<typeof resolveSettingsLocation>[0]
  const navigate = useNavigate()
  const refresh = useEnvStore((s) => s.refresh)
  const envState = useEnvStore((s) => s.state)
  // 网页版只读：在页面顶部说一次，不在每个字段上重复。
  const isWeb = !caps.envWrite
  React.useEffect(() => {
    void refresh()
  }, [refresh])

  const { tab, section, anchor } = resolveSettingsLocation(search)
  const requestedPage = settingsPageId(tab, section)
  const page = reachableSettingsPage(useVisibleSettingsPages(), requestedPage)
  const split = SPLIT_PAGES.has(page)

  useMainBreadcrumb('settings', t(settingsPageTitleKey(page)))

  const panelScopeRef = React.useRef<HTMLDivElement>(null)
  // 主区唯一的滚动容器（左右分栏的页由各栏自己滚动）。
  const contentRef = React.useRef<HTMLElement>(null)
  const headerRef = React.useRef<HTMLDivElement>(null)

  // 顶部固定区的高度随重启横幅变化；锚点的 scroll-margin 跟着它走，落点才不会被盖住。
  const [headerHeight, setHeaderHeight] = React.useState(0)
  React.useLayoutEffect(() => {
    const header = headerRef.current
    if (!header) return undefined
    const measure = (): void => setHeaderHeight(header.offsetHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    return () => observer.disconnect()
  }, [])

  React.useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0
  }, [page])

  React.useEffect(() => {
    if (anchor) scrollToAnchorWhenReady(anchor)
  }, [anchor, page])

  // 页内的按钮只说要跳到哪个锚点；锚点在别的页时先打开那一页。
  React.useEffect(() => {
    const onFocusAnchor = (event: Event): void => {
      const target = (event as CustomEvent<string>).detail
      const targetPage = settingsPageForAnchor(target)
      if (targetPage === undefined || targetPage === requestedPage) return
      openSettingsPage(navigate, targetPage, { anchor: target, replace: true })
    }
    window.addEventListener(FOCUS_ANCHOR_EVENT, onFocusAnchor)
    return () => window.removeEventListener(FOCUS_ANCHOR_EVENT, onFocusAnchor)
  }, [navigate, requestedPage])

  // 大标题滚到固定条下面后，固定条补上页名。记的是「哪一页的标题看不见了」，换页时不会闪一下旧状态。
  const [titleHiddenOn, setTitleHiddenOn] = React.useState<SettingsPageId | null>(null)
  React.useEffect(() => {
    const heading = contentRef.current?.querySelector('h1')
    if (split || !heading || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver(
      ([entry]) => setTitleHiddenOn(entry.isIntersecting ? null : page),
      { root: contentRef.current, rootMargin: `-${headerHeight}px 0px 0px 0px` }
    )
    observer.observe(heading)
    return () => observer.disconnect()
  }, [page, split, headerHeight])

  const reduceMotion = useReducedMotion()
  useGSAP(
    () => {
      if (reduceMotion) return
      const el = panelScopeRef.current
      if (!el) return
      gsap.from(el, { autoAlpha: 0, y: 4, duration: DUR.base, overwrite: 'auto' })
    },
    { dependencies: [page, reduceMotion], scope: panelScopeRef }
  )

  return (
    <section
      ref={contentRef}
      aria-label={t('nav.settings')}
      style={{ '--settings-header-h': `${headerHeight}px` } as React.CSSProperties}
      className={cn(
        'min-h-0 min-w-0 flex-1',
        split ? 'flex flex-col overflow-hidden' : 'overflow-y-auto scrollbar-thin'
      )}
    >
      <div ref={headerRef} data-settings-bar className="sticky top-0 z-20 shrink-0 bg-ink-1">
        <div className="flex h-11 items-center gap-1.5 px-4 text-body">
          <span className="shrink-0 text-ink-fg-2">{t(settingsTabLabelKey(tab))}</span>
          {titleHiddenOn === page ? (
            // 页名已经在 h1 里，读屏不用再听一遍。
            <span aria-hidden="true" className="flex min-w-0 items-center gap-1.5 text-ink-fg">
              <span className="shrink-0">›</span>
              <span className="truncate">{t(settingsPageTitleKey(page))}</span>
            </span>
          ) : null}
        </div>
        <div className={cn(COLUMN, 'pb-2 empty:hidden')}>
          <RestartBanner />
        </div>
      </div>
      {isWeb ? (
        <div className={cn(COLUMN, 'pt-4')}>
          <Surface role="note" className="py-2.5 text-aux text-ink-fg-1">
            {t('settings.env.remoteReadonly')}
          </Surface>
        </div>
      ) : null}
      {envState.status === 'error' ? (
        <div className={cn(COLUMN, 'pt-4')}>
          <Surface>
            <QueryErrorState
              title={t('settings.env.loadFailedTitle')}
              error={envState.cause}
              retryLabel={t('common.reload')}
              onRetry={() => void refresh()}
            />
          </Surface>
        </div>
      ) : null}
      {/* 淡入动画在里层：这一层一直可见，跳到「页首」时焦点才留得住。 */}
      <div
        id={SETTINGS_ANCHORS.page}
        className={cn(AI_TAB_ANCHOR_SCROLL_MT, split && 'flex min-h-0 flex-1 flex-col')}
      >
        <div
          key={page}
          ref={panelScopeRef}
          className={split ? 'min-h-0 flex-1' : cn(COLUMN, 'pb-24 pt-4')}
        >
          {split ? null : <PageHeader page={page} className="mb-7" />}
          <SettingsPageContent page={page} />
        </div>
      </div>
    </section>
  )
}
