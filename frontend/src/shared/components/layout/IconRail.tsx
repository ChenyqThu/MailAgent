// task 08-24-l4-nav-shell Step B — 方案 B 的 56px 图标导轨（常驻）。
//
// 画板基准 = 提案画布方案 B 板（ProposalB.dc.html）：
//   · 域格 = 40×40 按钮（icon 19px）+ 9px `.raillabel` 标签，格间 2px
//   · 选中格 = accent wash 圆角 10px pill + accent 字色；数字角标骑 icon 右上角
//   · 底部沉「运维」「设置」（icon 18px，格间 6px，距底 10px）
// 全部几何/明度在 authored CSS（index.css 的 nav shell 段），这里只出结构。
//
// 格 = registry 里带 rail 落位的 entry；格的脸（标签/图标）= NAV_DOMAINS 的域元
// 数据（邮件格画信封，面板里的收件箱行才画收件托盘）。点击语义由 Sidebar 注入：
// 恒为「导航到该域上次的落点」。
//
// task 09-01-sidebar-fluid-optimization：
//   · 格的 pointer / focus 进出经 onCellEnter / onCellLeave 报给 Sidebar，折叠态下用来
//     定时开关 peek（导轨自己不知道 peek 这回事）。
//   · 角标两种形状：数字（`badge.shape` 缺省）/ 6px 点（`shape:'dot'` 或次级 `entry.dot`）。
// 主菜单隐藏时（nav-shell 的 railHidden）整条变成贴着窗口左边缘的浮层，开合由 Sidebar 管。

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AnimatedIconActiveProvider } from '@shared/components/icons'
import {
  NAV_DOMAINS,
  NAV_RAIL_UPPER_DOMAINS,
  navRailEntries,
  type NavBadgeKind,
  type NavDomain,
  type NavEntry
} from '@shared/navigation/registry'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { useNavDomainLabel } from '@shared/navigation/useNavDomainLabel'
import { useRestartStore } from '@shared/state/restart'

import { restartLabels } from '../settings/envKeyLabels'
import { useHasFolderDraft } from '../settings/parts/folderDraft'

/** 底部沉的两个域（方案 B 板：运维 + 设置贴底）。 */
const BOTTOM_DOMAINS: readonly NavDomain[] = ['ops', 'settings']

/** 角标的意思，接在格名后面给读屏和悬停提示（角标本身对读屏隐藏）。 */
const BADGE_NOTE_KEY: Record<NavBadgeKind, string> = {
  inboxUnread: 'nav.badge.inboxUnread',
  matterAttention: 'nav.badge.matterAttention',
  agentUnread: 'nav.badge.agentUnread',
  matterRunning: 'nav.badge.matterRunning',
  groupUnread: 'nav.badge.groupUnread',
  teamsAttention: 'nav.badge.teamsAttention',
  decisionsWaiting: 'nav.badge.decisionsWaiting'
}

/** 格角标：主角标计数 >0 → 数字（或 dot 形状）；否则次级点 >0 → dot；都没有 → 无。
 *  同时给出角标的说明文字。 */
function railBadge(
  entry: NavEntry,
  badgeValue: Record<NavBadgeKind, number>,
  t: (key: string, vars?: Record<string, unknown>) => string
): { node: React.ReactElement; note: string } | null {
  const primary = entry.badge
  if (primary?.rail === true) {
    const value = badgeValue[primary.kind]
    if (value > 0) {
      const note = t(BADGE_NOTE_KEY[primary.kind], { count: value })
      if (primary.shape === 'dot') {
        return { node: <span className="railbadge" data-shape="dot" aria-hidden="true" />, note }
      }
      return {
        node: (
          <span className="railbadge" aria-hidden="true">
            {value > 99 ? '99+' : value}
          </span>
        ),
        note
      }
    }
  }
  if (entry.dot !== undefined && badgeValue[entry.dot.kind] > 0) {
    return {
      node: <span className="railbadge" data-shape="dot" aria-hidden="true" />,
      note: t(BADGE_NOTE_KEY[entry.dot.kind], { count: badgeValue[entry.dot.kind] })
    }
  }
  return null
}

function RailCell({
  entry,
  selected,
  badge,
  note,
  tip,
  onClick,
  onHover,
  onEnter,
  onLeave,
  onKeyDown
}: {
  entry: NavEntry
  selected: boolean
  badge: React.ReactElement | null
  /** 角标代表的事，接在名称后面（悬停提示和读屏）。 */
  note?: string
  /** 折叠态不挂悬停提示：peek 会在同一侧浮出，两者叠在一起。 */
  tip: boolean
  onClick(): void
  onHover?: () => void
  onEnter(): void
  onLeave(): void
  onKeyDown(e: React.KeyboardEvent<HTMLButtonElement>): void
}): React.ReactElement {
  // hover/focus 播放动画、selected 常态静止（prd v2 R3 的触发档）—— 与 NavRow 同款
  // AnimatedIconActiveProvider 机制；reduce 降级统一在 IconShell 内处理。
  const [iconActive, setIconActive] = useState(false)
  // task 09-02 misc10a —— AI Chat 格显示主 agent 名，取不到回落域 i18n；组件级 hook 调用
  // （每格一个 RailCell 实例，不是父层循环里调），Rules of Hooks 安全。
  const label = useNavDomainLabel(entry.domain)
  const name = note ? `${label} · ${note}` : label
  const meta = NAV_DOMAINS[entry.domain]
  const enter = (): void => {
    setIconActive(true)
    onHover?.()
    onEnter()
  }
  const leave = (): void => {
    setIconActive(false)
    onLeave()
  }
  const cell = (
    <button
      type="button"
      className="nav-rail-cell"
      data-selected={selected ? 'true' : undefined}
      data-domain={entry.domain}
      onClick={onClick}
      onPointerEnter={enter}
      onPointerLeave={leave}
      onFocus={enter}
      onBlur={leave}
      onKeyDown={onKeyDown}
      aria-label={name}
      aria-current={selected ? 'page' : undefined}
    >
      <span className="railbtn">
        {/* D6：icon 工厂只回裸组件；尺寸由 `.railbtn > svg` 的 authored CSS 定
            (19px，底部格 18px)，active 经 Context 下发 —— 这里都不传。 */}
        <AnimatedIconActiveProvider active={iconActive}>{meta.icon()}</AnimatedIconActiveProvider>
        {badge}
      </span>
      <span className="raillabel">{label}</span>
    </button>
  )
  return tip ? (
    <HoverTip asChild side="right" text={name} shortcut={entry.shortcutId}>
      {cell}
    </HoverTip>
  ) : (
    cell
  )
}

export interface IconRailProps {
  /** 门控过滤后的入口全集（本组件自己按 rail 投影）。 */
  entries: readonly NavEntry[]
  /** 当前路由归属的域；`null` = 路由不属于任何域（'/search' 有意不进 registry）
   *  ⇒ **没有格高亮**。别在这里回落成某个域：那会让那一格亮着，误导「当前在那个域」。 */
  activeDomain: NavDomain | null
  badgeValue: Record<NavBadgeKind, number>
  /** 「运维」格上的同步状态：dotClass 为 null 时一切正常、不画点；title 是完整的状态说明。 */
  sync: { dotClass: string | null; title: string }
  /** 主菜单隐藏、以浮层形式出现。 */
  floating: boolean
  /** 浮层此刻是否展开。 */
  floatingOpen: boolean
  /** 列表收起时指着格子会浮出列表，不再叠悬停提示。 */
  tips: boolean
  /** pointer / focus 进出整条主菜单（浮层的开合定时器由 Sidebar 管）。 */
  onRailEnter(): void
  onRailLeave(): void
  onRailFocus(e: React.FocusEvent): void
  onCellClick(entry: NavEntry): void
  onCellHover(entry: NavEntry): void
  /** pointer / focus 进出格（折叠态 peek 的定时器由 Sidebar 管）。 */
  onCellEnter(entry: NavEntry): void
  onCellLeave(entry: NavEntry): void
  /** 格上的按键（折叠态 → 进 peek）。 */
  onCellKeyDown(entry: NavEntry, e: React.KeyboardEvent<HTMLButtonElement>): void
}

export function IconRail({
  entries,
  activeDomain,
  badgeValue,
  sync,
  floating,
  floatingOpen,
  tips,
  onRailEnter,
  onRailLeave,
  onRailFocus,
  onCellClick,
  onCellHover,
  onCellEnter,
  onCellLeave,
  onCellKeyDown
}: IconRailProps): React.ReactElement {
  const { t } = useTranslation()
  const hasFolderDraft = useHasFolderDraft()
  const changedKeys = useRestartStore((s) => s.changedKeys)
  const restartCount = restartLabels(changedKeys, t).length
  const cells = navRailEntries(entries)
  const top = cells.filter((e) => !BOTTOM_DOMAINS.includes(e.domain))
  // 分隔线（原型 railsep）上方 = 邮件 / Teams / 事项 / AI Chat，下方 = 其余页面域。
  // 🔴 分组先于 rail.order：AI Chat 的 order 虽大于今日，仍排在分隔线**上方**的事项后面。
  // 手写期望的闸见 sidebar-contract 的 ALL_RAIL。
  const upperCells = top.filter((e) => NAV_RAIL_UPPER_DOMAINS.includes(e.domain))
  const lowerCells = top.filter((e) => !NAV_RAIL_UPPER_DOMAINS.includes(e.domain))
  const bottom = cells.filter((e) => BOTTOM_DOMAINS.includes(e.domain))

  /** 格上的状态点和说明：设置格看待重启与未保存，运维格看同步，其余按 registry 的角标。 */
  const cellBadge = (entry: NavEntry): { node: React.ReactElement | null; note?: string } => {
    if (entry.domain === 'settings' && (hasFolderDraft || restartCount > 0)) {
      return {
        node: <span className="railbadge" data-shape="dot" aria-hidden="true" />,
        note:
          restartCount > 0
            ? t('settings.restart.collapsed', { count: restartCount })
            : t('settings.unsavedBar.dot')
      }
    }
    if (entry.domain === 'ops') {
      return {
        node:
          sync.dotClass === null ? null : (
            <span
              className={`railbadge ${sync.dotClass}`}
              data-shape="dot"
              data-rail-sync=""
              aria-hidden="true"
            />
          ),
        note: sync.title
      }
    }
    return railBadge(entry, badgeValue, t) ?? { node: null }
  }

  const renderCell = (entry: NavEntry): React.ReactElement => {
    const badge = cellBadge(entry)
    return (
      <RailCell
        key={entry.id}
        entry={entry}
        selected={entry.domain === activeDomain}
        badge={badge.node}
        note={badge.note}
        onClick={() => onCellClick(entry)}
        onHover={entry.preloadOnHover === true ? () => onCellHover(entry) : undefined}
        tip={tips}
        onEnter={() => onCellEnter(entry)}
        onLeave={() => onCellLeave(entry)}
        onKeyDown={(e) => onCellKeyDown(entry, e)}
      />
    )
  }

  return (
    <div
      className={cn('nav-rail', floating && 'nav-rail--floating glass-pop')}
      data-nav-rail
      data-open={floating ? (floatingOpen ? 'true' : 'false') : undefined}
      onPointerEnter={onRailEnter}
      onPointerLeave={onRailLeave}
      onFocus={onRailFocus}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onRailLeave()
      }}
    >
      <div className="nav-rail-cells">
        {upperCells.map(renderCell)}
        {upperCells.length > 0 && lowerCells.length > 0 && (
          <div className="nav-rail-sep" aria-hidden />
        )}
        {lowerCells.map(renderCell)}
      </div>
      <div className="nav-rail-bottom">{bottom.map(renderCell)}</div>
    </div>
  )
}
