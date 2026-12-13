// task 08-24-l4-nav-shell Step B — 方案 B 的域二级栏（随域换内容）。
// task 08-27-l4-tab-workspace P1 — 定宽 336（左列总宽 392 = 导轨 56 + 336）：
//   · mail / chats 转 'page' 域（列表列由页面自己出），本组件不再渲染邮件
//     MAILBOXES / 文件夹树 / compose CTA / 账户 popover / agents tab 行；
//   · today 域 = 当天五节跳转（TodayNavPanel）；calendar 域 = 分组日历树
//     （CalendarSourcePanel）；ops / settings 仍是 registry 投影行
//     （P3 起 reports 也转 'page'：报告清单列就是它的二级栏；P4a 起 agents（团队）
//     也转 'page'：TeamWorkspace 自管清单列，过渡的 TeamNavPanel 已退役）。
//
// task 09-01-sidebar-fluid-optimization — 按域折叠 / 拖宽（state/nav-shell）：
//   · 外层 `.nav-panel` 宽读 `--app-second-w`（折叠态 0，过渡在 :root 变量上）；内层
//     `.nav-panel-inner` 按该域记忆值写内联 px，过渡期间行不换行不挤压；
//   · 域头右侧折叠钮（三条恢复入口之一的反向：收起）；
//   · `peek` 变体：折叠态 hover 导轨格时在浮层里渲染同一份内容 —— 根节点挂
//     `data-nav-panel-peek` 而不是 `data-nav-panel`（契约闸只认常驻那份），无折叠钮。
//
// 数据与写路径留在 Sidebar（组装层）：本组件只拿点击 handler，自己读只读的
// 路由 store 来定选中态。

import { cloneElement, isValidElement, useState } from 'react'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { ChevronsLeft, ExternalLink, MessageSquarePlus } from 'lucide-react'

import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'
import { AnimatedIconActiveProvider } from '@shared/components/icons'
import {
  isNavEntryActive,
  navDomainPanelEntries,
  navigateToSettingsTab,
  navLabel,
  type NavDomain,
  type NavEntry
} from '@shared/navigation/registry'
import { useNavDomainLabel } from '@shared/navigation/useNavDomainLabel'
import { useUpdaterStore } from '@shared/state/updater'
import {
  clampSettingsTab,
  SETTINGS_ANCHORS,
  SETTINGS_TABS,
  type SettingsTab
} from '@shared/lib/settingsTabs'
import { useMattersEnabled } from '@shared/components/matters/hooks'
import { CalendarSourcePanel } from '@shared/components/calendar/CalendarSourcePanel'
import { TodayNavPanel } from '@shared/components/today/TodayNavPanel'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Kbd } from '@shared/components/ui/Kbd'
import { FEEDBACK_BOARD_URL } from '@shared/feedback/contract'
import { useFeedbackStore } from '@shared/state/feedback'
import { useMailApi } from '@shared/hooks/useMailApi'

import { scrollToAnchorWhenReady } from '../settings/aiTabAnchors'
import { useHasFolderDraft } from '../settings/parts/folderDraft'
import { SETTINGS_TAB_ICON, settingsTabLabelKey } from '../settings/settingsTabMeta'

interface NavRowProps {
  icon: React.ReactNode
  label: string
  selected?: boolean
  onClick?: () => void
  right?: React.ReactNode
  /** hover/focus 意图预载 (task 08-20-perf-shell-prefetch-sidebar §①): 全仓没有
   *  TanStack <Link>, router 的 defaultPreload:'intent' 对 button+navigate 入口
   *  实际不触发 —— 大 chunk 的入口 (事项/通讯录) 用这个槽补 hover 预载。幂等
   *  (preloadRoute 自去重), 失败由调用方静默。 */
  onHover?: () => void
}

/** Inject `shrink-0` on the icon svg so it doesn't compress in flex layouts,
 *  while leaving the caller's existing className alone. The svg stays a
 *  DIRECT child of <button> — 多包一层 span 会破坏行内既有的 `button > svg`
 *  选择器约定。 */
function renderIcon(icon: React.ReactNode): React.ReactNode {
  if (!isValidElement<{ className?: string }>(icon)) return icon
  return cloneElement(icon, {
    className: cn('shrink-0', icon.props.className)
  })
}

export function NavRow({
  icon,
  label,
  selected,
  onClick,
  right,
  onHover
}: NavRowProps): React.ReactElement {
  // 整行 hover/focus 经 AnimatedIconActiveProvider（zero-DOM Context）驱动行内
  // AnimatedIcon 播放/复位 —— 不靠脆弱的 motion variant 传播（根因见
  // components/icons/AnimatedIcon.tsx 顶部复盘）。reduce 降级统一在 IconShell 内处理。
  const [iconActive, setIconActive] = useState(false)
  return (
    <button
      type="button"
      onClick={onClick}
      onPointerEnter={() => {
        setIconActive(true)
        onHover?.()
      }}
      onPointerLeave={() => setIconActive(false)}
      onFocus={() => {
        setIconActive(true)
        onHover?.()
      }}
      onBlur={() => setIconActive(false)}
      className={cn(
        // 画板 navrow: 30px 高 / 0 8px 内距 / 8px gap / 8px 圆角 (= --r-ctl)。
        'row relative w-full flex items-center gap-2 h-[30px] px-2 rounded-[var(--r-ctl)]',
        'text-body text-left transition-colors duration-fast',
        // 主题 v2 — 选中行 .acc-select accent wash (左光条由 .row-selected::before 提供)。
        selected
          ? 'row-selected acc-select text-ink-fg font-medium'
          : 'text-ink-fg-1 hover:bg-ink-3 hover:text-ink-fg active:bg-ink-4'
      )}
    >
      <AnimatedIconActiveProvider active={iconActive}>
        {renderIcon(icon)}
      </AnimatedIconActiveProvider>
      <span className="flex-1 truncate">{label}</span>
      {right && <span className="shrink-0">{right}</span>}
    </button>
  )
}

export function MatterAttentionBadge({ count }: { count: number }): React.ReactElement | null {
  if (count <= 0) return null
  return (
    <span className="min-w-[18px] rounded-full bg-fail px-1.5 py-0.5 text-center text-[10px] font-semibold font-mono tabular-nums text-white">
      {count}
    </span>
  )
}

export interface DomainPanelProps {
  domain: NavDomain
  /** 门控过滤后的入口全集（本组件自己按 domain 投影）。 */
  entries: readonly NavEntry[]
  /** 条目点击 —— 与 IconRail 的格点击共用 Sidebar 里的同一个 handler。 */
  onEntryClick(entry: NavEntry): void
  onEntryHover(entry: NavEntry): void
  /** 域头右侧的收起钮；不传 = 不渲染（peek 变体 / 抽屉态）。 */
  onCollapse?: () => void
  /** peek 变体（折叠态浮层里的那份）。 */
  peek?: boolean
  /** 内层定宽（该域记忆值 px）；过渡期间内容不随外层挤压。peek 变体不用。 */
  innerWidth?: number
}

export function DomainPanel({
  domain,
  entries,
  onEntryClick,
  onEntryHover,
  onCollapse,
  peek = false,
  innerWidth
}: DomainPanelProps): React.ReactElement {
  const { t } = useTranslation()
  const footerTextClass = useCjkMonoSwap('text-micro font-mono', 'text-meta')
  const domainLabel = useNavDomainLabel(domain)
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  // `?tab=` 搜索参 —— settings 域的 12 个 tab 直达行按 tab 细分选中。
  const searchTab = useRouterState({
    select: (s) => (s.location.search as { tab?: string }).tab
  })
  const mattersEnabled = useMattersEnabled()
  const appVersion = useUpdaterStore((s) => s.status.currentVersion)
  const openFeedback = useFeedbackStore((s) => s.openDialog)
  // 反馈是 Electron-only 面（截图 / 诊断包 / 绕 CSP 提交）—— 远程 web 不出这两行。
  const feedbackAvailable = useMailApi().feedback != null

  const rows = navDomainPanelEntries(entries, domain)

  /** registry 条目 → 一行。选中态与行尾（只剩 kbd 位）在这里定 —— 带徽标的条目
   *  （邮件五视图 / 事项 / 团队）都已随各自域转 'page'，本面板不再渲染计数。 */
  const renderEntry = (entry: NavEntry): React.ReactElement => (
    <NavRow
      key={entry.id}
      icon={entry.icon()}
      label={navLabel(entry, t)}
      selected={isNavEntryActive(entry, pathname)}
      onClick={() => onEntryClick(entry)}
      onHover={entry.preloadOnHover === true ? () => onEntryHover(entry) : undefined}
      right={entry.panel?.kbd === true ? <Kbd shortcut={entry.shortcutId} /> : undefined}
    />
  )

  /** 设置域的 tab 直达行 —— 设置节导航的**唯一**入口（0825 轮 3 从 SettingsShell 内嵌
   *  rail 迁入域面板，SettingsShell 那侧的水平 tab 条已随二级栏恒在一并退役）。
   *  词表单源 `SETTINGS_TABS`；matters tab 跟随模块开关。 */
  const activeSettingsTab = clampSettingsTab(searchTab)
  const hasFolderDraft = useHasFolderDraft()
  const renderSettingsTabRow = (tab: SettingsTab): React.ReactElement => {
    const Icon = SETTINGS_TAB_ICON[tab]
    return (
      <NavRow
        key={`settings-tab-${tab}`}
        icon={<Icon />}
        label={t(settingsTabLabelKey(tab), { defaultValue: tab })}
        selected={pathname === '/settings' && activeSettingsTab === tab}
        onClick={() => navigateToSettingsTab(navigate, tab)}
        right={
          tab === 'accounts' && hasFolderDraft ? (
            <span
              role="img"
              aria-label={t('settings.unsavedBar.dot')}
              className="block size-1.5 rounded-full bg-coral/100"
            />
          ) : undefined
        }
      />
    )
  }

  // 契约闸只认常驻那份（`[data-nav-panel]` 恰 1）；peek 变体另挂属性。
  const rootAttrs = peek
    ? { 'data-nav-panel-peek': true }
    : { 'data-nav-panel': true, 'data-nav-second': true }

  return (
    <div className={cn('nav-panel', peek && 'nav-panel--peek')} {...rootAttrs}>
      <div
        className="nav-panel-inner"
        style={!peek && innerWidth !== undefined ? { width: innerWidth } : undefined}
      >
        {/* ── 41px 域头 · 域名 + 收起钮 ───────────────────────────────────
            与 rail 头 / 右侧内容区顶栏 (height 41) 的分割线共线（画布修正版基线）。 */}
        <div className="nav-panel-header gap-1.5">
          <span className="flex-1 min-w-0 text-[13px] font-semibold text-ink-fg truncate">
            {domainLabel}
          </span>
          {onCollapse !== undefined && !peek && (
            <HoverTip asChild side="bottom" text={t('nav.collapse')} shortcut="navToggle">
              <button
                type="button"
                onClick={onCollapse}
                data-nav-panel-collapse
                className="shrink-0 p-1 rounded hover:bg-ink-3 active:bg-ink-4 text-ink-fg-2 hover:text-ink-fg transition-colors duration-fast"
                aria-label={t('nav.collapse')}
              >
                <ChevronsLeft size={13} strokeWidth={2} />
              </button>
            </HoverTip>
          )}
        </div>

        {/* ── 域内容 ─────────────────────────────────────────────────── */}
        {domain === 'today' ? (
          <TodayNavPanel />
        ) : domain === 'calendar' ? (
          <CalendarSourcePanel />
        ) : (
          <nav className="flex-1 overflow-y-auto scrollbar-thin px-1.5 pb-2 pt-1.5 space-y-px">
            {domain === 'settings'
              ? SETTINGS_TABS.filter((tab) => tab !== 'matters' || mattersEnabled).map(
                  renderSettingsTabRow
                )
              : rows.map(renderEntry)}
          </nav>
        )}

        {/* 设置域 footer（反馈两行 + 版本 + repo）—— 随节导航从设置页内嵌 rail 迁入。
            🔴 反馈入口在**二级栏底部**而不是内容区底部：内容区底部属于当前那个 tab，切一下
            就没了；这里是与 12 个 tab 无关的常驻位（task 08-27 P4a）。也不动导轨底部的
            同步状态点 —— 那是另一件事。 */}
        {domain === 'settings' && (
          <div
            className={cn(
              'shrink-0 border-t border-ink-border-soft px-3 py-3 text-ink-fg-2',
              footerTextClass
            )}
          >
            {feedbackAvailable && (
              <div className="mb-2 space-y-px font-sans">
                <NavRow
                  icon={<MessageSquarePlus size={15} strokeWidth={1.75} />}
                  label={t('feedback.entry.send')}
                  onClick={openFeedback}
                />
                <NavRow
                  icon={<ExternalLink size={15} strokeWidth={1.75} />}
                  label={t('feedback.entry.view')}
                  onClick={() => {
                    // 只读看板，浏览器打开就好（嵌 iframe 既要放 CSP 又没收益）。
                    window.open(FEEDBACK_BOARD_URL, '_blank', 'noopener,noreferrer')
                  }}
                  right={<span className="text-micro text-ink-fg-3">Notion</span>}
                />
              </div>
            )}
            <div className="flex items-center justify-between">
              <span>{t('nav.footer.version')}</span>
              <HoverTip asChild text={t('nav.versionTooltip')}>
                <button
                  type="button"
                  onClick={() => {
                    navigateToSettingsTab(navigate, 'general')
                    scrollToAnchorWhenReady(SETTINGS_ANCHORS.updates)
                  }}
                  className="hover:text-coral transition-colors duration-fast"
                >
                  v{appVersion}
                </button>
              </HoverTip>
            </div>
            <div className="flex items-center justify-between">
              <span>{t('nav.footer.repo')}</span>
              <a
                href="https://github.com/chenyqthu/MailAgent"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-coral transition-colors duration-fast"
              >
                GitHub
              </a>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
