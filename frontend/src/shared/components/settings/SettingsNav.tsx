// 设置的左列：搜索框，下面是大类和当前大类的子页；输入后换成搜索结果。
//
// 展开哪个大类、选中哪一页都从地址栏推出，没有自己的开合状态。

import * as React from 'react'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { SearchIcon, X } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { Input } from '@shared/components/ui/input'
import { Kbd } from '@shared/components/ui/Kbd'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { cn } from '@shared/lib/cn'
import {
  resolveSettingsLocation,
  settingsPageId,
  splitSettingsPageId,
  type SettingsPageId
} from '@shared/lib/settingsPages'
import { SETTINGS_TABS, type SettingsTab } from '@shared/lib/settingsTabs'
import { openSettingsPage } from '@shared/navigation/registry'
import { expandNavList, useNavShell } from '@shared/state/nav-shell'

import { openSettingsEntry } from './openSettingsEntry'
import { useHasFolderDraft } from './parts/folderDraft'
import {
  searchSettingsItems,
  SETTINGS_SEARCH_ITEMS,
  SETTINGS_SEARCH_SUGGESTIONS,
  settingsEntryPlace,
  type SettingsSearchEntry
} from './settingsSearchIndex'
import { SETTINGS_TAB_ICON, settingsPageTitleKey, settingsTabLabelKey } from './settingsTabMeta'
import { reachableSettingsPage, useVisibleSettingsPages, visiblePagesOf } from './useSettingsPages'

/** 列表刚展开的头几帧里输入框还不能聚焦，最多等这么多帧。 */
const FOCUS_FRAMES = 30

export interface SettingsNavProps {
  /** 收起左列后悬停浮出的那一份：快捷键归常驻的那份。 */
  peek: boolean
}

export function SettingsNav({ peek }: SettingsNavProps): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const visible = useVisibleSettingsPages()
  const inputRef = React.useRef<HTMLInputElement>(null)
  const idPrefix = React.useId()
  const listId = `${idPrefix}-results`

  const [query, setQuery] = React.useState('')
  const [activeIndex, setActiveIndex] = React.useState(0)
  const searching = query.trim() !== ''

  const matched = React.useMemo(
    () => (searching ? searchSettingsItems(query, visible, t) : []),
    [searching, query, visible, t]
  )
  const noMatch = matched.length === 0
  const groups = React.useMemo(() => {
    // 搜不到时把常用入口当作候选列出来，方向键和回车照常可用。
    const entries = noMatch
      ? SETTINGS_SEARCH_ITEMS.filter((entry) => SETTINGS_SEARCH_SUGGESTIONS.includes(entry.id))
      : matched
    // 命中最准的那条属于哪一组，哪一组就在前面，回车打开的总是第一条。
    return [...new Set(entries.map((entry) => entry.kind))].map((kind) => ({
      kind,
      entries: entries.filter((entry) => entry.kind === kind)
    }))
  }, [noMatch, matched])
  const results = groups.flatMap((group) => group.entries)
  const optionId = (index: number): string => `${idPrefix}-${index}`

  const changeQuery = (next: string): void => {
    setQuery(next)
    setActiveIndex(0)
  }

  // ⌘F 用来搜设置，不出浏览器自带的页内查找。左列收着时先展开，展开后输入框才能聚焦。
  const focusSearch = React.useCallback((event: KeyboardEvent) => {
    event.preventDefault()
    expandNavList()
    let frames = 0
    const focus = (): void => {
      const input = inputRef.current
      input?.focus({ preventScroll: true })
      input?.select()
      if (document.activeElement !== input && ++frames < FOCUS_FRAMES) requestAnimationFrame(focus)
    }
    focus()
    return true
  }, [])
  useKeymapShortcut('settingsSearch', focusSearch, { enabled: !peek })

  const activeId = searching ? optionId(activeIndex) : undefined
  React.useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [activeId])

  const selectEntry = (entry: SettingsSearchEntry): void => {
    openSettingsEntry(navigate, entry)
    changeQuery('')
    // 窄屏时左列是盖在内容上的抽屉，选定以后让出内容。
    useNavShell.getState().setDrawerOpen(false)
  }

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      if (query) {
        // 先只清空；抽屉和浮层也听 Esc，别把它们一起关了。
        event.stopPropagation()
        changeQuery('')
      } else {
        event.currentTarget.blur()
      }
      return
    }
    if (!searching) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((index) => (index + 1) % results.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((index) => (index - 1 + results.length) % results.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      selectEntry(results[activeIndex])
    }
  }

  return (
    <>
      <div className="relative mx-2.5 mb-1 mt-1.5 shrink-0">
        <SearchIcon
          size={14}
          active={false}
          className="pointer-events-none absolute inset-y-0 left-2.5 my-auto text-ink-fg-2"
        />
        <Input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-expanded={searching}
          aria-controls={listId}
          aria-activedescendant={activeId}
          aria-label={t('settings.search.aria')}
          value={query}
          onChange={(event) => changeQuery(event.target.value)}
          onKeyDown={onInputKeyDown}
          placeholder={t('settings.search.placeholder')}
          className="pl-8 pr-12 [&::-webkit-search-cancel-button]:hidden"
        />
        {query ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              changeQuery('')
              inputRef.current?.focus()
            }}
            aria-label={t('settings.clear')}
            className="absolute inset-y-0 right-1 my-auto size-6 px-0 text-ink-fg-2 [&_svg]:size-3.5"
          >
            <X aria-hidden />
          </Button>
        ) : (
          <Kbd
            shortcut="settingsSearch"
            className="pointer-events-none absolute inset-y-0 right-2 my-auto h-fit"
          />
        )}
      </div>

      {searching ? (
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin px-1.5 pb-2">
          {noMatch ? (
            <p className="px-2 pt-2 text-aux text-ink-fg">{t('settings.search.empty')}</p>
          ) : null}
          <div id={listId} role="listbox" aria-label={t('settings.search.aria')}>
            {groups.map(({ kind, entries }) => {
              const title = noMatch
                ? t('settings.search.suggestions')
                : t(`settings.search.groups.${kind}`)
              return (
                <div key={kind} role="group" aria-label={title} className="space-y-px">
                  <div className="px-2 pb-1 pt-2 text-aux text-ink-fg-2">{title}</div>
                  {entries.map((entry) => {
                    const index = results.indexOf(entry)
                    return (
                      <Button
                        key={entry.id}
                        id={optionId(index)}
                        type="button"
                        variant="ghost"
                        tabIndex={-1}
                        role="option"
                        aria-selected={index === activeIndex}
                        onMouseEnter={() => setActiveIndex(index)}
                        // 不让输入框失去焦点：点完可以接着用方向键。
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => selectEntry(entry)}
                        className={cn(
                          'h-auto w-full flex-col items-stretch gap-0 px-2 py-1.5 text-left font-normal',
                          index === activeIndex && 'bg-ink-3'
                        )}
                      >
                        <span className="truncate text-body text-ink-fg">{t(entry.titleKey)}</span>
                        <span className="truncate text-aux text-ink-fg-2">
                          {settingsEntryPlace(entry, t)}
                        </span>
                      </Button>
                    )
                  })}
                </div>
              )
            })}
          </div>
        </div>
      ) : (
        <SettingsPageList />
      )}
    </>
  )
}

/** 大类和子页。只有当前大类展开；只有一页的大类自己就是那一页，不展开。 */
function SettingsPageList(): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const visible = useVisibleSettingsPages()
  const hasFolderDraft = useHasFolderDraft()
  const idPrefix = React.useId()

  const current = useRouterState({
    select: ({ location }): SettingsPageId | null => {
      if (location.pathname !== '/settings') return null
      const { tab, section } = resolveSettingsLocation(location.search)
      return reachableSettingsPage(visible, settingsPageId(tab, section))
    }
  })
  const item = useRouterState({ select: (s) => (s.location.search as { item?: string }).item })
  const currentTab = current === null ? null : splitSettingsPageId(current).tab

  const open = (page: SettingsPageId): void => {
    // 连接器页记着看到哪一项，去同一大类的别的页转一圈回来还在原处。
    const keepItem = currentTab === 'connectors' && splitSettingsPageId(page).tab === 'connectors'
    openSettingsPage(navigate, page, keepItem ? { item } : {})
  }

  const draftDot = (
    <span
      role="img"
      aria-label={t('settings.unsavedBar.dot')}
      className="size-1.5 shrink-0 rounded-full bg-coral/100"
    />
  )

  const category = (tab: SettingsTab): React.ReactElement | null => {
    const pages = visiblePagesOf(visible, tab)
    if (pages.length === 0) return null
    const Icon = SETTINGS_TAB_ICON[tab]
    const expandable = pages.length > 1
    const expanded = expandable && tab === currentTab
    const regionId = `${idPrefix}-${tab}`
    return (
      <React.Fragment key={tab}>
        <NavButton
          selected={!expandable && tab === currentTab}
          onClick={() => open(pages[0])}
          className={cn(expanded && 'font-semibold text-ink-fg')}
          {...(expandable && { 'aria-expanded': expanded, 'aria-controls': regionId })}
        >
          <Icon size={15} />
          <span className="min-w-0 flex-1 truncate">{t(settingsTabLabelKey(tab))}</span>
          {tab === 'accounts' && hasFolderDraft && !expanded ? draftDot : null}
          {expandable ? <CollapseChevron expanded={expanded} className="text-ink-fg-2" /> : null}
        </NavButton>
        {expandable ? (
          // 选中行的左条伸到行外 6px，折叠区会裁剪，所以把裁剪框放宽再把内容缩回来。
          <CollapsibleRegion
            id={regionId}
            expanded={expanded}
            unmountOnExit
            className="-mx-1.5"
            bodyClassName="space-y-px px-1.5 pb-1"
          >
            {pages.map((page) => (
              <NavButton
                key={page}
                selected={page === current}
                onClick={() => open(page)}
                className="pl-[31px]"
              >
                <span className="min-w-0 flex-1 truncate">{t(settingsPageTitleKey(page))}</span>
                {page === 'accounts/folders' && hasFolderDraft ? draftDot : null}
              </NavButton>
            ))}
          </CollapsibleRegion>
        ) : null}
      </React.Fragment>
    )
  }

  return (
    <nav
      aria-label={t('nav.settings')}
      className="min-h-0 flex-1 space-y-px overflow-y-auto scrollbar-thin px-1.5 pb-2 pt-0.5"
    >
      {SETTINGS_TABS.map(category)}
    </nav>
  )
}

/** 尺寸和选中样式与其他主菜单的左列行一致。 */
function NavButton({
  selected,
  className,
  ...props
}: React.ComponentProps<typeof Button> & { selected: boolean }): React.ReactElement {
  return (
    <Button
      type="button"
      variant="ghost"
      aria-current={selected ? 'page' : undefined}
      className={cn(
        'relative h-[30px] w-full justify-start px-2 text-left text-body font-normal [&_svg]:size-[15px]',
        className,
        selected &&
          'row-selected acc-select font-medium text-ink-fg hover:bg-[var(--sel-wash)] active:bg-[var(--sel-wash)]'
      )}
      {...props}
    />
  )
}
