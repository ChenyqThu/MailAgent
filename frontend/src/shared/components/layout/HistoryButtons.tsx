// 顶栏的后退、前进。点一下走一步；右键或按住不放列出那个方向最近的几条，点哪条跳哪条。

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Globe } from 'lucide-react'

import { ArrowLeftIcon, ArrowRightIcon, SearchIcon } from '@shared/components/icons'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { NAV_DOMAINS, navDomainLabel } from '@shared/navigation/registry'
import { goBack, goForward, goToHistory } from '@shared/navigation/useNavHistory'
import {
  canGoBack,
  canGoForward,
  useNavHistory,
  type HistoryEntry,
  type HistoryPlace
} from '@shared/state/nav-history'

const LONG_PRESS_MS = 400
const MENU_LIMIT = 12
const MENU_WIDTH = 260

function placeIcon(place: HistoryPlace): React.ReactElement {
  if (place === 'search') return <SearchIcon size={16} />
  if (place === 'browser') return <Globe size={16} strokeWidth={1.75} />
  return NAV_DOMAINS[place].icon()
}

function HistoryButton({ dir }: { dir: 'back' | 'forward' }): React.ReactElement {
  const { t } = useTranslation()
  const back = dir === 'back'
  const enabled = useNavHistory(back ? canGoBack : canGoForward)
  const entries = useNavHistory((s) => s.entries)
  const index = useNavHistory((s) => s.index)
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 按住打开菜单后松手还会来一次 click，那一次不算。
  const heldRef = useRef(false)

  const cancelPress = (): void => {
    if (pressTimer.current !== null) clearTimeout(pressTimer.current)
    pressTimer.current = null
  }
  useEffect(() => cancelPress, [])

  const nameOf = ({ place, title }: HistoryEntry): string =>
    title ||
    (place === 'search'
      ? t('tabs.searchTitle')
      : place === 'browser'
        ? t('tabs.browserTitle')
        : navDomainLabel(place, t))

  // 离现在最近的在最上面。
  const items: PopmenuItem[] = (
    back
      ? entries.slice(Math.max(0, index - MENU_LIMIT), Math.max(0, index)).reverse()
      : entries.slice(index + 1, index + 1 + MENU_LIMIT)
  ).map((entry, i) => ({
    kind: 'action',
    id: String(i),
    label: nameOf(entry),
    icon: placeIcon(entry.place),
    onSelect: () => goToHistory(back ? index - 1 - i : index + 1 + i)
  }))

  const Icon = back ? ArrowLeftIcon : ArrowRightIcon
  const label = t(back ? 'nav.back' : 'nav.forward')

  return (
    <>
      <HoverTip
        asChild
        side="bottom"
        text={label}
        shortcut={back ? 'navBack' : 'navForward'}
        hideOnPointerDown
      >
        <button
          ref={triggerRef}
          type="button"
          className="topbar-btn"
          aria-label={label}
          // 不用 disabled：原生禁用的按钮收不到悬停，提示出不来。
          aria-disabled={!enabled || undefined}
          aria-haspopup="menu"
          aria-expanded={open}
          onPointerDown={(e) => {
            heldRef.current = false
            if (!enabled || e.button !== 0) return
            pressTimer.current = setTimeout(() => {
              heldRef.current = true
              setOpen(true)
            }, LONG_PRESS_MS)
          }}
          onPointerUp={cancelPress}
          onPointerLeave={cancelPress}
          onContextMenu={(e) => {
            e.preventDefault()
            cancelPress()
            if (enabled) setOpen(true)
          }}
          onClick={() => {
            if (heldRef.current) {
              heldRef.current = false
              return
            }
            setOpen(false)
            if (enabled) (back ? goBack : goForward)()
          }}
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <Icon size={16} />
        </button>
      </HoverTip>
      <Popmenu
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={t(back ? 'nav.backMenu' : 'nav.forwardMenu')}
        items={items}
        triggerRef={triggerRef}
        portal
        align="start"
        width={MENU_WIDTH}
      />
    </>
  )
}

export function HistoryButtons(): React.ReactElement {
  return (
    <>
      <HistoryButton dir="back" />
      <HistoryButton dir="forward" />
    </>
  )
}
