// 44px 顶栏 = 左段（红绿灯占位、收起按钮、后退、前进）+ 标签条 + 右段（搜索、通知、问 AI）。
//
// 每个主菜单、每种收起状态下按钮和顺序都一样。左段宽度跟随 --app-nav-w（nav-shell store 写），
// 右缘与左列边界共线；左列收窄到装不下时按内容宽，标签条接着往左排（nav-shell.css）。更新按钮
// 只在有新版本时出现，插在搜索左边，右边三个不挪位置。
//
// 中间是当前主菜单的标签条；没有标签的主菜单留空，仍可拖动窗口。
//
// Windows 与网页版没有红绿灯，占位照留。窄屏抽屉态的左上是菜单按钮，没有红绿灯占位。

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  AnimatedIconActiveProvider,
  MenuIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  SearchIcon
} from '@shared/components/icons'
import { TabStrip } from '@shared/components/tabs/TabStrip'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useCommandPalette } from '@shared/state/command-palette'
import {
  toggleNavPanel,
  useNavPanelOpen,
  useNavRailHidden,
  useNavShell
} from '@shared/state/nav-shell'
import { isTabbedDomain, selectActiveId, useTabWorkspace } from '@shared/state/tab-workspace'

import { NotificationBellBadge } from '../notifications/NotificationBellBadge'
import { AskAiButton } from './AskAiButton'
import { HistoryButtons } from './HistoryButtons'
import { UpdateIndicator } from './UpdateIndicator'

const NO_DRAG = { WebkitAppRegion: 'no-drag' } as React.CSSProperties

/** 收起按钮；抽屉态是打开菜单的按钮。名称说清这一下收的是列表还是主菜单。 */
function NavToggleButton(): React.ReactElement {
  const { t } = useTranslation()
  const drawer = useNavShell((s) => s.mode === 'drawer')
  const hasList = useNavShell((s) => s.domain !== null)
  const railHidden = useNavRailHidden()
  const open = useNavPanelOpen()
  const [active, setActive] = useState(false)

  const label = drawer
    ? t('nav.drawer')
    : railHidden
      ? t('nav.railShow')
      : !hasList
        ? t('nav.railHide')
        : open
          ? t('nav.listCollapse')
          : t('nav.listExpand')
  const Icon = drawer ? MenuIcon : open ? PanelLeftCloseIcon : PanelLeftOpenIcon

  return (
    <HoverTip asChild side="bottom" text={label} shortcut={drawer ? undefined : 'navToggle'}>
      <button
        type="button"
        className="topbar-btn"
        onClick={toggleNavPanel}
        onPointerEnter={() => setActive(true)}
        onPointerLeave={() => setActive(false)}
        aria-label={label}
        aria-expanded={open}
        data-nav-toggle={drawer ? undefined : ''}
        data-nav-drawer-toggle={drawer ? '' : undefined}
        style={NO_DRAG}
      >
        <AnimatedIconActiveProvider active={active}>
          <Icon size={16} />
        </AnimatedIconActiveProvider>
      </button>
    </HoverTip>
  )
}

function SearchButton(): React.ReactElement {
  const { t } = useTranslation()
  const togglePalette = useCommandPalette((s) => s.toggle)
  const [active, setActive] = useState(false)
  return (
    <HoverTip asChild side="bottom" text={t('search.title')} shortcut="commandPalette">
      <button
        type="button"
        className="topbar-btn"
        onClick={togglePalette}
        onPointerEnter={() => setActive(true)}
        onPointerLeave={() => setActive(false)}
        aria-label={t('search.title')}
        style={NO_DRAG}
      >
        <AnimatedIconActiveProvider active={active}>
          <SearchIcon size={16} />
        </AnimatedIconActiveProvider>
      </button>
    </HoverTip>
  )
}

export function TitleBar(): React.ReactElement {
  const mode = useNavShell((s) => s.mode)
  const domain = useTabWorkspace((s) => s.domain)
  // 搜索页和内置浏览器可以在没有标签的主菜单里打开，停在它们上面时要有地方关。
  const showTabs = useTabWorkspace((s) => isTabbedDomain(s.domain) || selectActiveId(s) !== null)
  return (
    <header
      className="h-titlebar shrink-0 flex items-stretch select-none"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      <div className="topbar-left" data-nav-mode={mode}>
        {mode === 'fixed' && <div className="topbar-lights" aria-hidden />}
        <NavToggleButton />
        <div className="flex-1" />
        <HistoryButtons />
      </div>
      {/* 整行保持可拖拽，交互件各自 no-drag。 */}
      {showTabs ? <TabStrip key={domain} /> : <div className="flex-1" />}
      <div className="topbar-right">
        <UpdateIndicator />
        <SearchButton />
        <NotificationBellBadge />
        <AskAiButton />
      </div>
    </header>
  )
}
