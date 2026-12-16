import React from 'react'
import { useTranslation } from 'react-i18next'
import {
  Bookmark,
  Clock,
  Loader2,
  Search as SearchIcon,
  Settings,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'
import { cn } from '@shared/lib/cn'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Kbd } from '@shared/components/ui/Kbd'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import type { ShortcutId } from '@shared/keymap'
import type { SearchAgentPhase, SearchHit } from '@shared/api/types'
import type { PaletteCommand } from '@shared/state/command-context'
import { EmailHitRow } from './EmailHitRow'
import { LibraryHitRow, LibrarySearchWarnings } from './LibraryHitRow'
import { MatterHitRow } from './MatterHitRow'
import { PersonHitRow } from './PersonHitRow'
import { TeamsHitRow } from '@shared/components/search/TeamsHitRow'
import { HINT_CJK_CLASS, HINT_MONO_CLASS, KBD_CLASS, RowHint } from './PaletteRowHint'
import { PaletteThinkingPhrases } from './PaletteThinkingPhrases'
import { EmailSearchFailedTile, ProviderFailedRow } from './PaletteSearchFailed'
import { lookupMattersForEmail, type PaletteScope } from './paletteMatters'
import { type Group, IS_WEB, SEARCH_SYNTAX_HINTS, enterHintKey } from './commandPaletteTypes'
import type { UseCommandPaletteActionsResult } from './useCommandPaletteActions'
import type { UseCommandPaletteSearchResult } from './useCommandPaletteSearch'

interface GroupHeaderProps {
  title: string
  countLabel?: string
  subtitle?: string
  aside?: React.ReactNode
}

function GroupHeader({ title, countLabel, subtitle, aside }: GroupHeaderProps): React.ReactElement {
  const textClass = useCjkMonoSwap('text-micro font-mono uppercase tracking-[0.08em]', 'text-aux')
  return (
    <h2 className={cn(textClass, 'text-ink-fg-2 px-5 py-1.5 flex items-center gap-2')}>
      <span>{title}</span>
      {countLabel !== undefined && (
        <>
          <span className="text-ink-fg-3">·</span>
          <span className="text-ink-fg-3 tabular-nums">{countLabel}</span>
        </>
      )}
      {subtitle && (
        <>
          <span className="text-ink-fg-3">·</span>
          <span className="text-ink-fg-3 normal-case tracking-normal">{subtitle}</span>
        </>
      )}
      {aside && (
        <span className="ml-auto flex items-center gap-1.5 text-ink-fg-3 normal-case tracking-normal">
          {aside}
        </span>
      )}
    </h2>
  )
}

/** 底栏的一条键位说明；键位从键位表取。 */
function KbdHint({ shortcut, label }: { shortcut: ShortcutId; label: string }): React.ReactElement {
  return (
    <span className="flex items-center gap-1.5">
      <Kbd shortcut={shortcut} className={KBD_CLASS} />
      <span className="normal-case">{label}</span>
    </span>
  )
}

/** 对象名、命令组这类会出现中文的组标题，不用等宽字。 */
function TextGroupHeader({ title }: { title: string }): React.ReactElement {
  return <h2 className="truncate px-5 py-1.5 text-aux text-ink-fg-2">{title}</h2>
}

function optionProps(
  idx: number,
  highlight: number
): React.ComponentProps<'li'> & {
  'data-flat-idx': number
} {
  const selected = idx === highlight
  return {
    role: 'option',
    id: `palette-opt-${idx}`,
    'data-flat-idx': idx,
    'aria-selected': selected,
    className: cn('pal-row', selected && 'is-selected')
  }
}

function CommandRows({
  commands,
  start,
  highlight
}: {
  commands: readonly PaletteCommand[]
  start: number
  highlight: number
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="px-3 space-y-px">
      {commands.map((command, i) => {
        const Icon = command.icon
        const shortcut = command.shortcut && shortcutDisplay(command.shortcut)
        return (
          <li
            key={command.id}
            {...optionProps(start + i, highlight)}
            onClick={() => void command.run()}
          >
            <span className="w-5 h-5 grid place-items-center text-ink-fg-2 shrink-0">
              {Icon && <Icon size={14} strokeWidth={1.75} />}
            </span>
            <span className="text-body flex-1 truncate text-ink-fg">{command.label}</span>
            <RowHint label={t('palette.kbd.run')} />
            {shortcut && <kbd className={cn(KBD_CLASS, 'shrink-0')}>{shortcut}</kbd>}
          </li>
        )
      })}
    </div>
  )
}

/** 高亮跟随真实的鼠标移动（CommandPalette 的 onPointerMove），行自己的移入事件不用。 */
const ignoreRowEnter = (): void => {}

function FooterDot(): React.ReactElement {
  return <span className="text-ink-fg-3">·</span>
}

export interface CommandPaletteListProps {
  search: UseCommandPaletteSearchResult
  actions: UseCommandPaletteActionsResult
  scope: PaletteScope
  focusInput: () => void
  clearHistory: () => void
  aiSearching: boolean
  aiPhase: SearchAgentPhase
  aiPhaseDetail: string | null
  aiSummary: string | null
  aiHits: SearchHit[]
  showAiEmpty: boolean
  showEmailGroup: boolean
  lastLatencyMs: number | null
}

export function CommandPaletteList({
  search,
  actions,
  scope,
  focusInput,
  clearHistory,
  aiSearching,
  aiPhase,
  aiPhaseDetail,
  aiSummary,
  aiHits,
  showAiEmpty,
  showEmailGroup,
  lastLatencyMs
}: CommandPaletteListProps): React.ReactElement {
  const { t } = useTranslation()
  const syntaxLabelCls = useCjkMonoSwap('text-micro uppercase tracking-wide', 'text-aux')
  const footerTextCls = useCjkMonoSwap(HINT_MONO_CLASS, HINT_CJK_CLASS)
  const linkActionCls = useCjkMonoSwap('text-micro', 'text-aux')
  const {
    hasQuery,
    scopeVisibility,
    queryTerms,
    mattersEnabled,
    visibleMatterHits,
    isSearchingMatters,
    contactsEnabled,
    visibleContactHits,
    contactOverflow,
    isSearchingContacts,
    libraryHits,
    libraryWarnings,
    isSearchingLibrary,
    teamsEnabled,
    teamsHits,
    teamsWarnings,
    isSearchingTeams,
    isSearching,
    dedupedHits,
    totalIndexed,
    failed,
    matterLookupData: lookupMattersData
  } = search
  const {
    contextGroups,
    jumpItems,
    recallItems,
    commandItems,
    settingsItems,
    actionItems,
    flat,
    highlight,
    retry,
    activateMatter,
    activateContact,
    activateLibraryFile,
    activateTeamsHit,
    openTeamsInSearchPage,
    activateHit,
    switchToPlainSearch
  } = actions
  const hasHits = dedupedHits.length > 0

  const startOf = (group: Group): number => flat.findIndex((entry) => entry.group === group)
  const jumpStartIdx = startOf('jump')
  const recallStartIdx = startOf('recall')
  const settingsStartIdx = startOf('settings')
  const matterStartIdx = startOf('matter')
  const contactStartIdx = startOf('contact')
  const libraryStartIdx = startOf('library')
  const teamsStartIdx = startOf('teams')
  const aiStartIdx = startOf('ai')
  const emailStartIdx = startOf('email')
  const actionStartIdx = startOf('actions')

  return (
    <>
      <ul
        id="palette-listbox"
        role="listbox"
        aria-label={t('palette.aria.list')}
        className="flex-1 overflow-y-auto scrollbar-thin py-2"
      >
        {scopeVisibility.showNonProviderGroups && (
          <>
            {contextGroups.map(({ group, title, commands }) => (
              <React.Fragment key={group}>
                <TextGroupHeader title={title} />
                <CommandRows commands={commands} start={startOf(group)} highlight={highlight} />
              </React.Fragment>
            ))}

            {jumpItems.length > 0 && (
              <>
                <GroupHeader
                  title={t('palette.groups.jump')}
                  countLabel={String(jumpItems.length)}
                />
                <div className="px-3 space-y-px">
                  {jumpItems.map((j, i) => (
                    <li
                      key={j.id}
                      {...optionProps(jumpStartIdx + i, highlight)}
                      onClick={j.isAiEntry ? () => void actions.runAiSearch() : j.run}
                    >
                      <span className="w-5 h-5 grid place-items-center text-ink-fg-2 shrink-0">
                        {j.icon}
                      </span>
                      {j.label}
                      <RowHint
                        label={j.isAiEntry ? t('palette.kbd.aiSearch') : t('palette.kbd.open')}
                      />
                    </li>
                  ))}
                </div>
              </>
            )}

            {commandItems.length > 0 && (
              <>
                <TextGroupHeader title={t('palette.commands.title')} />
                <CommandRows
                  commands={commandItems}
                  start={startOf('command')}
                  highlight={highlight}
                />
              </>
            )}

            {(['history', 'saved'] as const).map((kind) => {
              const rows = recallItems.filter((row) => row.kind === kind)
              if (rows.length === 0) return null
              const isHistory = kind === 'history'
              const Icon = isHistory ? Clock : Bookmark
              const RemoveIcon = isHistory ? X : Trash2
              const removeLabel = t(isHistory ? 'palette.history.remove' : 'palette.saved.remove')
              return (
                <React.Fragment key={kind}>
                  <GroupHeader
                    title={t(isHistory ? 'palette.groups.recent' : 'palette.groups.saved')}
                    countLabel={String(rows.length)}
                    aside={
                      isHistory ? (
                        <button
                          type="button"
                          onClick={() => {
                            clearHistory()
                            focusInput()
                          }}
                          className="text-aux text-ink-fg-3 hover:text-ink-fg transition normal-case tracking-normal"
                        >
                          {t('palette.history.clear')}
                        </button>
                      ) : undefined
                    }
                  />
                  <div className="px-3 space-y-px">
                    {rows.map((row) => {
                      const idx = recallStartIdx + recallItems.indexOf(row)
                      const selected = idx === highlight
                      return (
                        <div
                          key={row.id}
                          data-flat-idx={idx}
                          className={cn('pal-row group', selected && 'is-selected')}
                        >
                          <button
                            type="button"
                            role="option"
                            id={`palette-opt-${idx}`}
                            aria-selected={selected}
                            onClick={row.run}
                            // 点击范围铺满整行；移除按钮在它上面。
                            className="flex min-w-0 flex-1 items-center gap-2.5 text-left after:absolute after:inset-0"
                          >
                            <span className="w-5 h-5 grid place-items-center text-ink-fg-2 shrink-0">
                              <Icon size={14} strokeWidth={1.75} />
                            </span>
                            <span className="text-body flex-1 truncate text-ink-fg-1">
                              {row.label}
                            </span>
                          </button>
                          <RowHint shortcut="paletteRemoveRecent" label={t('palette.kbd.remove')} />
                          <HoverTip asChild text={removeLabel}>
                            <button
                              type="button"
                              onClick={() => {
                                row.remove()
                                focusInput()
                              }}
                              aria-label={removeLabel}
                              className={cn(
                                'relative z-10 text-ink-fg-3 hover:text-ink-fg p-1 rounded hover:bg-ink-fg/[0.08] transition shrink-0',
                                !selected &&
                                  'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                              )}
                            >
                              <RemoveIcon size={12} strokeWidth={2} />
                            </button>
                          </HoverTip>
                        </div>
                      )
                    })}
                  </div>
                </React.Fragment>
              )
            })}

            {settingsItems.length > 0 && (
              <>
                <TextGroupHeader title={t('palette.settings.title')} />
                <div className="px-3 space-y-px">
                  {settingsItems.map((row, i) => (
                    <li
                      key={row.id}
                      {...optionProps(settingsStartIdx + i, highlight)}
                      onClick={row.run}
                    >
                      <span className="w-5 h-5 grid place-items-center text-ink-fg-2 shrink-0">
                        <Settings size={14} strokeWidth={1.75} />
                      </span>
                      <span className="text-body flex-1 truncate">
                        <span className="text-ink-fg font-medium">{row.label}</span>
                        <span className="text-ink-fg-3 mx-1">·</span>
                        <span className="text-ink-fg-2">{row.tabLabel}</span>
                      </span>
                      <RowHint label={t('palette.kbd.open')} />
                    </li>
                  ))}
                </div>
              </>
            )}
          </>
        )}

        {mattersEnabled &&
        scopeVisibility.showMatter &&
        hasQuery &&
        (visibleMatterHits.length > 0 || scope === 'matter' || failed.matter) ? (
          <>
            <GroupHeader
              title={t('palette.matters.title')}
              countLabel={failed.matter ? undefined : String(visibleMatterHits.length)}
              aside={
                isSearchingMatters ? (
                  <>
                    <Loader2
                      size={12}
                      strokeWidth={2}
                      className="animate-spin text-ink-fg-2 motion-reduce:animate-none"
                      aria-hidden
                    />
                    <span>{t('palette.searching')}</span>
                  </>
                ) : undefined
              }
            />
            {failed.matter ? (
              <ProviderFailedRow
                flatIdx={matterStartIdx}
                selected={matterStartIdx === highlight}
                onRetry={() => retry('matter')}
              />
            ) : visibleMatterHits.length > 0 ? (
              <div className="space-y-px px-3">
                {visibleMatterHits.map((matter, index) => {
                  const idx = matterStartIdx + index
                  return (
                    <MatterHitRow
                      key={matter.public_id}
                      matter={matter}
                      flatIdx={idx}
                      selected={idx === highlight}
                      setHighlight={ignoreRowEnter}
                      queryTerms={queryTerms}
                      onActivate={() => activateMatter(matter)}
                    />
                  )
                })}
              </div>
            ) : (
              <div className="px-5">
                <div className="empty-tile">
                  {isSearchingMatters ? (
                    <Loader2
                      size={18}
                      strokeWidth={1.75}
                      className="animate-spin text-ink-fg-3 motion-reduce:animate-none"
                      aria-hidden
                    />
                  ) : (
                    <SearchIcon
                      size={18}
                      strokeWidth={1.75}
                      className="text-ink-fg-3"
                      aria-hidden
                    />
                  )}
                  <div className="text-aux text-ink-fg-1">
                    {isSearchingMatters ? t('palette.searching') : t('palette.matters.emptyTitle')}
                  </div>
                  {!isSearchingMatters ? (
                    <div className="text-center text-aux text-ink-fg-3">
                      {t('palette.matters.emptyHint')}
                    </div>
                  ) : null}
                </div>
              </div>
            )}
          </>
        ) : null}

        {contactsEnabled &&
        scopeVisibility.showContact &&
        hasQuery &&
        (visibleContactHits.length > 0 || scope === 'contact' || failed.contact) ? (
          <>
            <GroupHeader
              title={t('palette.contacts.title')}
              countLabel={failed.contact ? undefined : String(visibleContactHits.length)}
              aside={
                isSearchingContacts ? (
                  <>
                    <Loader2
                      size={12}
                      strokeWidth={2}
                      className="animate-spin text-ink-fg-2 motion-reduce:animate-none"
                      aria-hidden
                    />
                    <span>{t('palette.searching')}</span>
                  </>
                ) : undefined
              }
            />
            {failed.contact ? (
              <ProviderFailedRow
                flatIdx={contactStartIdx}
                selected={contactStartIdx === highlight}
                onRetry={() => retry('contact')}
              />
            ) : visibleContactHits.length > 0 ? (
              <>
                <div className="space-y-px px-3">
                  {visibleContactHits.map((contact, index) => {
                    const idx = contactStartIdx + index
                    return (
                      <PersonHitRow
                        key={contact.id}
                        contact={contact}
                        flatIdx={idx}
                        selected={idx === highlight}
                        setHighlight={ignoreRowEnter}
                        queryTerms={queryTerms}
                        onActivate={() => activateContact(contact)}
                      />
                    )
                  })}
                </div>
                {contactOverflow > 0 ? (
                  <div className="px-5 pb-1 pt-0.5 text-[10px] text-ink-fg-3">
                    {t('palette.contacts.moreMatches', { n: contactOverflow })}
                  </div>
                ) : null}
              </>
            ) : (
              <div className="px-5">
                <div className="empty-tile">
                  {isSearchingContacts ? (
                    <Loader2
                      size={18}
                      strokeWidth={1.75}
                      className="animate-spin text-ink-fg-3 motion-reduce:animate-none"
                      aria-hidden
                    />
                  ) : (
                    <SearchIcon
                      size={18}
                      strokeWidth={1.75}
                      className="text-ink-fg-3"
                      aria-hidden
                    />
                  )}
                  <div className="text-aux text-ink-fg-1">
                    {isSearchingContacts
                      ? t('palette.searching')
                      : t('palette.contacts.emptyTitle')}
                  </div>
                  {!isSearchingContacts ? (
                    <div className="text-center text-aux text-ink-fg-3">
                      {t('palette.contacts.emptyHint')}
                    </div>
                  ) : null}
                </div>
              </div>
            )}
          </>
        ) : null}

        {!IS_WEB &&
        scopeVisibility.showLibrary &&
        hasQuery &&
        (libraryHits.length > 0 ||
          libraryWarnings.length > 0 ||
          scope === 'library' ||
          failed.library) ? (
          <>
            <GroupHeader
              title={t('library.search.groupTitle')}
              countLabel={failed.library ? undefined : String(libraryHits.length)}
              aside={
                isSearchingLibrary ? (
                  <>
                    <Loader2
                      size={12}
                      strokeWidth={2}
                      className="animate-spin text-ink-fg-2 motion-reduce:animate-none"
                      aria-hidden
                    />
                    <span>{t('palette.searching')}</span>
                  </>
                ) : undefined
              }
            />
            <LibrarySearchWarnings warnings={libraryWarnings} className="px-5 pb-1 pt-0.5" />
            {failed.library ? (
              <ProviderFailedRow
                flatIdx={libraryStartIdx}
                selected={libraryStartIdx === highlight}
                onRetry={() => retry('library')}
              />
            ) : libraryHits.length > 0 ? (
              <div className="space-y-px px-3">
                {libraryHits.map((file, index) => {
                  const idx = libraryStartIdx + index
                  return (
                    <LibraryHitRow
                      key={file.id}
                      hit={file}
                      flatIdx={idx}
                      selected={idx === highlight}
                      setHighlight={ignoreRowEnter}
                      queryTerms={queryTerms}
                      onActivate={() => activateLibraryFile(file.id)}
                    />
                  )
                })}
              </div>
            ) : libraryWarnings.length === 0 ? (
              <div className="px-5">
                <div className="empty-tile">
                  {isSearchingLibrary ? (
                    <Loader2
                      size={18}
                      strokeWidth={1.75}
                      className="animate-spin text-ink-fg-3 motion-reduce:animate-none"
                      aria-hidden
                    />
                  ) : (
                    <SearchIcon
                      size={18}
                      strokeWidth={1.75}
                      className="text-ink-fg-3"
                      aria-hidden
                    />
                  )}
                  <div className="text-aux text-ink-fg-1">
                    {isSearchingLibrary ? t('palette.searching') : t('library.search.empty')}
                  </div>
                  {!isSearchingLibrary ? (
                    <div className="text-center text-aux text-ink-fg-3">
                      {t('library.search.emptyHint')}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
          </>
        ) : null}

        {teamsEnabled &&
        scopeVisibility.showTeams &&
        hasQuery &&
        (teamsHits.length > 0 || teamsWarnings.length > 0 || scope === 'teams' || failed.teams) ? (
          <>
            <GroupHeader
              title={t('palette.teams.title')}
              countLabel={failed.teams ? undefined : String(teamsHits.length)}
              aside={
                isSearchingTeams ? (
                  <>
                    <Loader2
                      size={12}
                      strokeWidth={2}
                      className="animate-spin text-ink-fg-2 motion-reduce:animate-none"
                      aria-hidden
                    />
                    <span>{t('palette.searching')}</span>
                  </>
                ) : undefined
              }
            />
            <LibrarySearchWarnings warnings={teamsWarnings} className="px-5 pb-1 pt-0.5" />
            {failed.teams ? (
              <ProviderFailedRow
                flatIdx={teamsStartIdx}
                selected={teamsStartIdx === highlight}
                onRetry={() => retry('teams')}
              />
            ) : teamsHits.length > 0 ? (
              <>
                <div className="space-y-px px-3">
                  {teamsHits.map((hit, index) => {
                    const idx = teamsStartIdx + index
                    return (
                      <TeamsHitRow
                        key={`${hit.conversationId}:${hit.messageId}`}
                        hit={hit}
                        flatIdx={idx}
                        selected={idx === highlight}
                        setHighlight={ignoreRowEnter}
                        queryTerms={queryTerms}
                        onActivate={() => activateTeamsHit(hit)}
                      />
                    )
                  })}
                </div>
                <div className="px-5 pt-0.5 pb-1">
                  <button
                    type="button"
                    onClick={openTeamsInSearchPage}
                    className={cn(
                      linkActionCls,
                      'text-ink-fg-2 hover:text-ink-fg inline-flex items-center gap-1 transition'
                    )}
                  >
                    <SearchIcon size={11} strokeWidth={2} className="shrink-0" aria-hidden />
                    <span>{t('palette.teams.viewInSearch')}</span>
                  </button>
                </div>
              </>
            ) : teamsWarnings.length === 0 ? (
              <div className="px-5">
                <div className="empty-tile">
                  {isSearchingTeams ? (
                    <Loader2
                      size={18}
                      strokeWidth={1.75}
                      className="animate-spin text-ink-fg-3 motion-reduce:animate-none"
                      aria-hidden
                    />
                  ) : (
                    <SearchIcon
                      size={18}
                      strokeWidth={1.75}
                      className="text-ink-fg-3"
                      aria-hidden
                    />
                  )}
                  <div className="text-aux text-ink-fg-1">
                    {isSearchingTeams ? t('palette.searching') : t('palette.teams.emptyTitle')}
                  </div>
                  {!isSearchingTeams ? (
                    <div className="text-center text-aux text-ink-fg-3">
                      {t('palette.teams.emptyHint')}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
          </>
        ) : null}

        {scopeVisibility.showEmail && (aiSearching || aiHits.length > 0 || showAiEmpty) && (
          <>
            <GroupHeader
              title={t('palette.groups.aiSearch')}
              countLabel={aiHits.length > 0 ? String(aiHits.length) : undefined}
            />
            {aiSearching && (
              <div className="px-5 py-1.5 flex items-center gap-2 text-aux text-ink-fg-2">
                <Sparkles
                  size={14}
                  strokeWidth={1.75}
                  className="shrink-0 text-coral"
                  aria-hidden
                />
                <PaletteThinkingPhrases phase={aiPhase} detail={aiPhaseDetail} />
              </div>
            )}
            {!aiSearching && aiSummary && (
              <div className="px-5 py-1.5 flex items-start gap-2 text-aux text-ink-fg-1">
                <Sparkles
                  size={14}
                  strokeWidth={1.75}
                  className="mt-px shrink-0 text-coral"
                  aria-hidden
                />
                <span className="leading-snug min-w-0 break-words">
                  {t('palette.ai.summary', { text: aiSummary })}
                </span>
              </div>
            )}
            {aiHits.length > 0 && (
              <div className="px-3 space-y-px">
                {aiHits.map((h, i) => {
                  const idx = aiStartIdx + i
                  const selected = idx === highlight
                  return (
                    <EmailHitRow
                      key={`ai-${h.internal_id}`}
                      hit={h}
                      flatIdx={idx}
                      selected={selected}
                      setHighlight={ignoreRowEnter}
                      queryTerms={queryTerms}
                      onActivate={() => activateHit(h)}
                      matterLinks={
                        mattersEnabled && lookupMattersData
                          ? lookupMattersForEmail(lookupMattersData, h.internal_id)
                          : undefined
                      }
                    />
                  )
                })}
              </div>
            )}
            {showAiEmpty && (
              <div className="px-5 pb-1">
                <div className="empty-tile">
                  <Sparkles size={18} strokeWidth={1.75} className="text-ink-fg-3" aria-hidden />
                  <div className="text-aux text-ink-fg-1">{t('palette.ai.emptyTitle')}</div>
                  <div className="text-aux text-ink-fg-3">{t('palette.ai.emptyHint')}</div>
                </div>
              </div>
            )}
            {(aiHits.length > 0 || showAiEmpty) && (
              <div className="px-5 pt-0.5 pb-1">
                <button
                  type="button"
                  onClick={switchToPlainSearch}
                  className="text-micro text-ink-fg-2 hover:text-ink-fg inline-flex items-center gap-1 transition"
                >
                  <SearchIcon size={11} strokeWidth={2} className="shrink-0" aria-hidden />
                  <span>{t('palette.ai.viewInPlain')}</span>
                </button>
              </div>
            )}
          </>
        )}

        {showEmailGroup && (
          <>
            <GroupHeader
              title={t('palette.groups.email')}
              countLabel={failed.email ? undefined : String(dedupedHits.length)}
              aside={
                isSearching ? (
                  <>
                    <Loader2
                      size={12}
                      strokeWidth={2}
                      className="animate-spin motion-reduce:animate-none text-ink-fg-2"
                      aria-hidden
                    />
                    <span>{t('palette.searching')}</span>
                  </>
                ) : undefined
              }
            />
            {failed.email ? (
              <div className="px-5">
                <EmailSearchFailedTile
                  flatIdx={emailStartIdx}
                  selected={emailStartIdx === highlight}
                  onRetry={() => retry('email')}
                />
              </div>
            ) : hasHits ? (
              <div className="px-3 space-y-px">
                {dedupedHits.map((h, i) => {
                  const idx = emailStartIdx + i
                  const selected = idx === highlight
                  return (
                    <EmailHitRow
                      key={h.internal_id}
                      hit={h}
                      flatIdx={idx}
                      selected={selected}
                      setHighlight={ignoreRowEnter}
                      queryTerms={queryTerms}
                      onActivate={() => activateHit(h)}
                      matterLinks={
                        mattersEnabled && lookupMattersData
                          ? lookupMattersForEmail(lookupMattersData, h.internal_id)
                          : undefined
                      }
                    />
                  )
                })}
              </div>
            ) : (
              <div className="px-5">
                <div className="empty-tile">
                  {isSearching ? (
                    <Loader2
                      size={18}
                      strokeWidth={1.75}
                      className="animate-spin motion-reduce:animate-none text-ink-fg-3"
                      aria-hidden
                    />
                  ) : (
                    <SearchIcon
                      size={18}
                      strokeWidth={1.75}
                      className="text-ink-fg-3"
                      aria-hidden
                    />
                  )}
                  <div className="text-aux text-ink-fg-1">
                    {isSearching ? t('palette.searching') : t('palette.email.emptyTitle')}
                  </div>
                  {!isSearching && (
                    <>
                      <div className="text-aux text-ink-fg-3">{t('palette.email.emptyHint')}</div>
                      <div className="mt-1.5 flex flex-col items-center gap-1">
                        <div className={cn(syntaxLabelCls, 'text-ink-fg-3')}>
                          {t('palette.email.syntaxLabel')}
                        </div>
                        <div className="flex flex-wrap justify-center gap-x-2.5 gap-y-1">
                          {SEARCH_SYNTAX_HINTS.map((h) => (
                            <span
                              key={h.token}
                              className="text-micro inline-flex items-center gap-1"
                            >
                              <code className="font-mono text-ink-fg-1 bg-ink-fg/[0.06] px-1 py-px rounded">
                                {h.token}
                              </code>
                              <span className="text-ink-fg-3">{t(h.labelKey)}</span>
                            </span>
                          ))}
                        </div>
                        <div className="text-aux text-ink-fg-3">
                          {t('palette.email.syntaxHint')}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}
          </>
        )}

        {scopeVisibility.showNonProviderGroups && actionItems.length > 0 && (
          <>
            <GroupHeader
              title={t('palette.groups.actions')}
              subtitle={t('palette.actions.subtitle', { n: dedupedHits.length })}
            />
            <div className="px-3 space-y-px pb-1">
              {actionItems.map((a, i) => (
                <li key={a.id} {...optionProps(actionStartIdx + i, highlight)} onClick={a.run}>
                  <span
                    className={cn(
                      'w-5 h-5 grid place-items-center shrink-0',
                      a.iconTone === 'ok' ? 'text-ok' : 'text-info'
                    )}
                  >
                    {a.icon}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-body text-ink-fg truncate">{a.label}</div>
                    <div className="text-meta text-ink-fg-2 truncate mt-0.5">{a.meta}</div>
                  </div>
                  <RowHint label={t('palette.kbd.run')} />
                </li>
              ))}
            </div>
          </>
        )}
      </ul>

      <footer
        className={cn(
          'px-3 h-8 border-t border-ink-border-soft flex items-center gap-3 text-ink-fg-2 shrink-0',
          footerTextCls
        )}
      >
        <KbdHint shortcut="paletteNavigate" label={t('palette.kbd.navigate')} />
        <FooterDot />
        <KbdHint shortcut="paletteNextGroup" label={t('palette.kbd.selectGroup')} />
        <FooterDot />
        <KbdHint shortcut="paletteRun" label={t(enterHintKey(flat[highlight]))} />
        {!IS_WEB && (
          <>
            <FooterDot />
            <KbdHint shortcut="paletteAiSearch" label={t('palette.kbd.aiSearch')} />
          </>
        )}
        <FooterDot />
        <KbdHint shortcut="paletteDismiss" label={t('palette.kbd.dismiss')} />

        <span className="ml-auto flex items-center gap-2">
          {totalIndexed !== null && (
            <span
              className="tabular-nums"
              title={
                lastLatencyMs !== null
                  ? t('palette.email.latencyTitle', { ms: lastLatencyMs })
                  : undefined
              }
            >
              {t('palette.email.countLabel', { n: dedupedHits.length, total: totalIndexed })}
            </span>
          )}
        </span>
      </footer>
    </>
  )
}
