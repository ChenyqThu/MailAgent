// Sprint 18 §PR C — Settings 三列 shell.
//
// Layout:
//   PageFrame (TitleBar + nav shell)
//     └── SettingsShell
//           └── content pane (760 max-w, glass-3 surface, overflow-y-auto)
//                 └── one <Tabs.Content> per tab
//
// 节导航**只有一处**：域二级栏（DomainPanel 的设置分支，词表/图标同源
// settingsTabMeta）。本组件不出任何 tab 触发面 —— Tabs root 纯粹由 URL 驱动
// （`value={tab}`），没有 TabsList/TabsTrigger。
//
// Active tab 来自 URL search param `?tab=general` (validateSearch 在
// router-instance.tsx 处理 enum + default). 切 tab 由 DomainPanel 的行写 search,
// 这样浏览器返回 / 刷新 / 深链都对得上.
//
// Mount 时调用 useEnvStore.refresh() 拉一次 env:get 缓存; 后续每个
// EnvField 从 store 读, 不再单独 IPC.

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { Info } from 'lucide-react'

import { gsap, useGSAP, DUR } from '@shared/lib/gsap'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { Tabs, TabsContent } from '@shared/components/ui/tabs'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { useEnvStore } from '@shared/state/env'
import { useMainBreadcrumb } from '@shared/state/main-breadcrumb'
import { useMattersEnabled } from '@shared/components/matters/hooks'
import { cn } from '@shared/lib/cn'
import {
  clampSettingsTab,
  legacyAnchorForTab,
  SETTINGS_ANCHORS,
  type SettingsTab
} from '@shared/lib/settingsTabs'

import { AI_TAB_ANCHOR_SCROLL_MT, scrollToAnchorWhenReady } from './aiTabAnchors'
import { RestartBanner } from './RestartBanner'
import { SettingsSearchBar } from './SettingsSearchBar'
import { settingsTabLabelKey } from './settingsTabMeta'
import { SettingsHeaderSlotContext, SettingsScrollContext } from './settingsScrollContext'
import { AccountsTab } from './tabs/AccountsTab'
import { AiTab } from './tabs/AiTab'
import { ConnectorsTab } from './tabs/ConnectorsTab'
import { GeneralTab } from './tabs/GeneralTab'
import { IntegrationsTab } from './tabs/IntegrationsTab'
import { UpdatesTab } from './tabs/UpdatesTab'
import { LabsTab } from './tabs/LabsTab'
import { MattersTab } from './tabs/MattersTab'
import { NotificationsTab } from './tabs/NotificationsTab'
import { RealtimeStorageTab } from './tabs/RealtimeStorageTab'
import { RemoteAccessTab } from './tabs/RemoteAccessTab'
import { SyncTab } from './tabs/SyncTab'

export function SettingsShell(): React.ReactElement {
  const { t } = useTranslation()
  const search = useSearch({ strict: false }) as {
    tab?: string
    section?: 'connectors' | 'mcp'
    anchor?: string
    item?: string
  }
  const navigate = useNavigate()
  const refresh = useEnvStore((s) => s.refresh)
  const envState = useEnvStore((s) => s.state)
  const mattersEnabled = useMattersEnabled()
  // Remote web (HttpApi) is read-only: env.set is notImplemented and every
  // EnvField renders disabled. Surface that ONCE here as a page-level note,
  // instead of repeating it on each of the ~72 fields (which would also
  // clobber each field's own helper). Mirror EnvField.tsx's VITE_BUILD_TARGET
  // probe.
  const isWeb =
    (import.meta as unknown as { env?: { VITE_BUILD_TARGET?: string } }).env?.VITE_BUILD_TARGET ===
    'web'
  React.useEffect(() => {
    void refresh()
  }, [refresh])

  const rawTab = typeof search.tab === 'string' ? search.tab : undefined
  const tab: SettingsTab = clampSettingsTab(rawTab)
  const anchor =
    typeof search.anchor === 'string' && search.anchor.length > 0
      ? search.anchor
      : legacyAnchorForTab(rawTab)
  const isConnectorsTab = tab === 'connectors'

  React.useEffect(() => {
    if (anchor) {
      scrollToAnchorWhenReady(anchor)
    }
  }, [anchor, tab])

  // 主标签第二段 = 当前分节（design §三）。label key 走 settingsTabMeta 的同一份约定，
  // 与二级栏的设置分节行同名。
  useMainBreadcrumb('settings', t(settingsTabLabelKey(tab), { defaultValue: tab }))

  // 切 tab 时当前激活 panel 淡入. Radix TabsContent 仅 mount/unmount 无过渡 (硬替换),
  // 这里给 panel 容器做 autoAlpha 0→1 + y:4→0 (DUR.base). reduced-motion 短路.
  const panelScopeRef = React.useRef<HTMLDivElement>(null)
  const reduceMotion = useReducedMotion()
  // 08-01 PR4 — 内容区 `<section>` 是本页**唯一**滚动容器；AiTab 的右侧锚点导航要拿它
  // 做 active 追踪的 root，经 context 递下去（Radix TabsContent 挡着，prop 传不下去）。
  const contentRef = React.useRef<HTMLElement>(null)
  const headerRef = React.useRef<HTMLDivElement>(null)
  const [headerSlot, setHeaderSlot] = React.useState<HTMLElement | null>(null)

  // 顶部固定区的高度随横幅和锚点条变化；锚点的 scroll-margin 跟着它走，落点才不会被盖住。
  React.useLayoutEffect(() => {
    const header = headerRef.current
    const content = contentRef.current
    if (!header || !content) return undefined
    const measure = (): void =>
      content.style.setProperty('--settings-header-h', `${header.offsetHeight}px`)
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    return () => observer.disconnect()
  }, [])

  useGSAP(
    () => {
      if (reduceMotion) return
      const el = panelScopeRef.current
      if (!el) return
      gsap.from(el, { autoAlpha: 0, y: 4, duration: DUR.base, overwrite: 'auto' })
    },
    { dependencies: [tab, reduceMotion], scope: panelScopeRef }
  )

  return (
    <Tabs
      value={tab}
      // 🔴 不接 onValueChange：本组件不出触发面，切 tab 恒经域二级栏写 `?tab=`，
      // 再由上面的 `value={tab}` 单向读回来 —— 写 URL 是唯一入口，没有第二条腿。
      orientation="horizontal"
      // Sprint 18 review — SettingsLayout passes `mainClassName="flex"`
      // 让 <main> 变成 row flex 容器, 这里 Tabs root 直接 stretch 填高度.
      // `min-w-0` 让长 content 行 (env path / tag-list) 在 flex 子项中
      // 正确 shrink, 不会强行撑爆父级宽度.
      className="flex flex-col flex-1 min-h-0 min-w-0"
    >
      {/* section 是唯一的滚动容器。搜索框、重启横幅和分节自己的锚点条都在同一个
          sticky 容器里，不会互相盖住。 */}
      <section
        ref={contentRef}
        aria-label={t('nav.settings')}
        className={`glass-3 flex-1 min-w-0 min-h-0 ${
          isConnectorsTab ? 'flex flex-col overflow-hidden' : 'overflow-y-auto scrollbar-thin'
        }`}
      >
        <div
          ref={headerRef}
          className="sticky top-0 z-20 shrink-0 border-b border-ink-border-soft bg-ink-1/85 backdrop-blur-md"
        >
          <div className="relative z-10 px-4 py-2">
            <div className="mx-auto w-full max-w-[760px]">
              <SettingsSearchBar includeMatters={mattersEnabled} />
            </div>
          </div>
          <RestartBanner />
          <div ref={setHeaderSlot} />
        </div>
        {isWeb ? (
          <div
            role="note"
            className="mx-auto w-full max-w-full md:max-w-[760px] px-4 sm:px-6 md:px-10 pt-6 md:pt-4"
          >
            <div className="flex items-center gap-2 rounded-md border border-ink-border-soft bg-ink-3/40 px-3 py-2 text-aux text-ink-fg-2">
              <Info className="size-4 shrink-0 text-ink-fg-3" aria-hidden="true" />
              <span>{t('settings.env.remoteReadonly')}</span>
            </div>
          </div>
        ) : null}
        {envState.status === 'error' ? (
          <div className="mx-auto w-full max-w-full md:max-w-[760px] px-4 sm:px-6 md:px-10 pt-6 md:pt-4">
            <QueryErrorState
              title={t('settings.env.loadFailedTitle')}
              error={envState.cause}
              retryLabel={t('common.reload')}
              onRetry={() => void refresh()}
              className="rounded-md border border-ink-border-soft bg-ink-3/40"
            />
          </div>
        ) : null}
        <SettingsScrollContext.Provider value={contentRef}>
          <SettingsHeaderSlotContext.Provider value={headerSlot}>
            {/* 淡入动画在里层：这一层一直可见，跳到「分节开头」时焦点才留得住。 */}
            <div
              id={SETTINGS_ANCHORS.page}
              className={cn(
                AI_TAB_ANCHOR_SCROLL_MT,
                isConnectorsTab && 'flex min-h-0 flex-1 flex-col'
              )}
            >
              <div
                ref={panelScopeRef}
                className={
                  isConnectorsTab
                    ? 'min-h-0 flex-1'
                    : 'mx-auto w-full max-w-full md:max-w-[760px] px-4 sm:px-6 md:px-10 pt-6 md:pt-8 pb-24'
                }
              >
                <TabsContent value="general">
                  <GeneralTab />
                  <div id={SETTINGS_ANCHORS.updates} className={AI_TAB_ANCHOR_SCROLL_MT}>
                    <UpdatesTab />
                  </div>
                </TabsContent>
                <TabsContent value="accounts">
                  <AccountsTab
                    syncSlot={
                      <div id={SETTINGS_ANCHORS.sync} className={AI_TAB_ANCHOR_SCROLL_MT}>
                        <SyncTab embedded />
                      </div>
                    }
                  />
                </TabsContent>
                <TabsContent value="ai">
                  <AiTab />
                </TabsContent>
                <TabsContent value="connectors" className="h-full min-h-0">
                  <ConnectorsTab
                    initialSection={
                      search.section === 'mcp' || rawTab === 'mcp' ? 'mcp' : 'connectors'
                    }
                    onSectionChange={(section) =>
                      void navigate({
                        to: '/settings',
                        // 带上连接器页的选中项，从 MCP 服务切回来还在原处。
                        search: { tab: 'connectors', section, item: search.item },
                        replace: true
                      })
                    }
                  />
                </TabsContent>
                <TabsContent value="matters">
                  <MattersTab />
                </TabsContent>
                <TabsContent value="notifications">
                  <NotificationsTab />
                </TabsContent>
                <TabsContent value="integrations">
                  <IntegrationsTab />
                </TabsContent>
                <TabsContent value="realtime">
                  <RealtimeStorageTab />
                  <div
                    id={SETTINGS_ANCHORS.remote}
                    className={cn(
                      'mt-10 border-t border-ink-border-soft pt-8',
                      AI_TAB_ANCHOR_SCROLL_MT
                    )}
                  >
                    <RemoteAccessTab />
                  </div>
                </TabsContent>
                <TabsContent value="labs">
                  <LabsTab />
                </TabsContent>
              </div>
            </div>
          </SettingsHeaderSlotContext.Provider>
        </SettingsScrollContext.Provider>
      </section>
    </Tabs>
  )
}
