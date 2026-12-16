// /search 的单标签页结果区，从 SearchTabPage 拆出（组件 300 行上限）。
// 纯视图：只渲染当前激活分类 Tab 的结果面板；AI 展示态（searching / summary / phase /
// completed）直接读 search-tab store —— 它就是 SSoT，经 props 转一手只会多一层会漂的镜像。
//
// 🔴 每个分类面板内的行渲染顺序 = SearchTabPage 里对应 effectiveActiveTab 的 flat 键盘序
// 构造顺序，两边靠这条注释互指：改任一侧顺序必须同步另一侧，否则 ↑↓ 高亮会落错行。
// FLAT_BASE 让行 DOM id（`palette-opt-N`）与叠在页面上的 ⌘K 面板错开，不撞重复 id。

import { useTranslation } from 'react-i18next'
import { Loader2, Search as SearchGlyph, Sparkles } from 'lucide-react'

import type { SearchHit } from '@shared/api/types'
import type { ContactRowDto } from '@shared/api/types/contact'
import type { LibrarySearchHit } from '@shared/api/types/library'
import type { Matter } from '@shared/api/types/matter'
import type { TeamsSearchHitDto } from '@shared/api/teams'
import { EmailHitRow } from '@shared/components/command/EmailHitRow'
import { LibraryHitRow, LibrarySearchWarnings } from '@shared/components/command/LibraryHitRow'
import { MatterHitRow } from '@shared/components/command/MatterHitRow'
import { PersonHitRow } from '@shared/components/command/PersonHitRow'
import {
  EmailSearchFailedTile,
  ProviderFailedRow
} from '@shared/components/command/PaletteSearchFailed'
import { PaletteThinkingPhrases } from '@shared/components/command/PaletteThinkingPhrases'
import type { PaletteProvider } from '@shared/components/command/commandPaletteTypes'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'
import { type SearchCategoryId, useSearchTabPage } from '@shared/state/search-tab'

import { TeamsHitRow } from './TeamsHitRow'

/** 页内结果行的 flatIdx 基值（DOM id 错开 ⌘K 面板的 0 基）。 */
export const FLAT_BASE = 1000

/** 组头 —— 与 ⌘K 的 GroupHeader 同款：标题走 i18n，中文界面经 useCjkMonoSwap 换成正文字体。 */
function GroupHead({
  title,
  count,
  busy,
  busyLabel
}: {
  title: string
  count?: number
  busy?: boolean
  busyLabel?: string
}): React.ReactElement {
  const textClass = useCjkMonoSwap('text-micro font-mono uppercase tracking-[0.08em]', 'text-aux')
  return (
    <h2 className={cn(textClass, 'flex items-center gap-2 px-2 pb-1.5 pt-5 text-ink-fg-2')}>
      <span>{title}</span>
      {count !== undefined && (
        <>
          <span className="text-ink-fg-3">·</span>
          <span className="tabular-nums text-ink-fg-3">{count}</span>
        </>
      )}
      {busy === true && (
        <span className="ml-auto flex items-center gap-1.5 normal-case tracking-normal text-ink-fg-3">
          <Loader2
            size={12}
            strokeWidth={2}
            className="animate-spin motion-reduce:animate-none"
            aria-hidden
          />
          <span>{busyLabel}</span>
        </span>
      )}
    </h2>
  )
}

function EmptyResultTile({
  busy,
  busyLabel,
  emptyTitle,
  emptyHint
}: {
  busy: boolean
  busyLabel: string
  emptyTitle: string
  emptyHint: string
}): React.ReactElement {
  return (
    <div className="px-2">
      <div className="empty-tile">
        {busy ? (
          <Loader2
            size={18}
            strokeWidth={1.75}
            className="animate-spin text-ink-fg-3 motion-reduce:animate-none"
            aria-hidden
          />
        ) : (
          <SearchGlyph size={18} strokeWidth={1.75} className="text-ink-fg-3" aria-hidden />
        )}
        <div className="text-aux text-ink-fg-1">{busy ? busyLabel : emptyTitle}</div>
        {!busy && <div className="text-meta text-ink-fg-3">{emptyHint}</div>}
      </div>
    </div>
  )
}

export interface SearchResultGroupsProps {
  readonly activeTab: SearchCategoryId
  readonly queryTerms: ReadonlyArray<string>
  /** 页面持有的 0 基高亮光标（行侧回报的 flatIdx 已含 FLAT_BASE，父级减掉）。 */
  readonly highlight: number
  onRowHighlight(flatIdx: number): void
  readonly matterHits: readonly Matter[]
  readonly mattersBusy: boolean
  readonly contactHits: readonly ContactRowDto[]
  readonly contactsBusy: boolean
  readonly contactOverflow: number
  readonly libraryHits: readonly (LibrarySearchHit & { id: number })[]
  readonly libraryBusy: boolean
  readonly libraryWarnings: readonly string[]
  readonly teamsHits: readonly TeamsSearchHitDto[]
  readonly teamsBusy: boolean
  readonly teamsWarnings: readonly string[]
  /** AI 命中与去重后的 FTS 命中（去重在页面 —— flat 序也用同两份，保证下标对齐）。 */
  readonly aiHits: readonly SearchHit[]
  readonly dedupedHits: readonly SearchHit[]
  readonly emailBusy: boolean
  readonly failed: Readonly<Record<PaletteProvider, boolean>>
  onRetry(provider: PaletteProvider): void
  onActivateHit(hit: SearchHit): void
  onActivateTeamsHit(hit: TeamsSearchHitDto): void
  onActivateMatter(matter: Matter): void
  onActivateContact(contact: ContactRowDto): void
  onActivateLibraryFile(fileId: number): void
}

export function SearchResultGroups({
  activeTab,
  queryTerms,
  highlight,
  onRowHighlight,
  matterHits,
  mattersBusy,
  contactHits,
  contactsBusy,
  contactOverflow,
  libraryHits,
  libraryBusy,
  libraryWarnings,
  teamsHits,
  teamsBusy,
  teamsWarnings,
  aiHits,
  dedupedHits,
  emailBusy,
  failed,
  onRetry,
  onActivateHit,
  onActivateTeamsHit,
  onActivateMatter,
  onActivateContact,
  onActivateLibraryFile
}: SearchResultGroupsProps): React.ReactElement {
  const { t } = useTranslation()
  const aiSearching = useSearchTabPage((s) => s.aiSearching)
  const aiSummary = useSearchTabPage((s) => s.aiSummary)
  const aiCompleted = useSearchTabPage((s) => s.aiCompleted)
  const aiPhase = useSearchTabPage((s) => s.aiPhase)
  const aiPhaseDetail = useSearchTabPage((s) => s.aiPhaseDetail)

  const showAiEmpty = aiCompleted && !aiSearching && aiHits.length === 0
  const showAiGroup = aiSearching || aiHits.length > 0 || showAiEmpty
  const showEmailGroup = dedupedHits.length > 0 || aiHits.length === 0 || failed.email

  const failedProps = (
    provider: PaletteProvider,
    index: number
  ): { flatIdx: number; selected: boolean; onRetry(): void } => ({
    flatIdx: FLAT_BASE + index,
    selected: index === highlight,
    onRetry: () => onRetry(provider)
  })

  return (
    <ul role="listbox" aria-label={t('tabs.searchTitle')} className="flex flex-col">
      {activeTab === 'email' && (
        <>
          {showAiGroup && (
            <>
              <GroupHead
                title={t('palette.groups.aiSearch')}
                count={aiHits.length > 0 ? aiHits.length : undefined}
              />
              {aiSearching && (
                <div className="flex items-center gap-2 px-2 py-1.5 text-aux text-ink-fg-2">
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
                <div className="flex items-start gap-2 px-2 py-1.5 text-aux text-ink-fg-1">
                  <Sparkles
                    size={14}
                    strokeWidth={1.75}
                    className="mt-px shrink-0 text-coral"
                    aria-hidden
                  />
                  <span className="min-w-0 break-words leading-snug">
                    {t('palette.ai.summary', { text: aiSummary })}
                  </span>
                </div>
              )}
              {aiHits.length > 0 && (
                <div className="space-y-px">
                  {aiHits.map((h, i) => {
                    const idx = FLAT_BASE + i
                    return (
                      <EmailHitRow
                        key={`ai-${h.internal_id}`}
                        hit={h}
                        flatIdx={idx}
                        selected={i === highlight}
                        setHighlight={onRowHighlight}
                        queryTerms={queryTerms}
                        onActivate={() => onActivateHit(h)}
                      />
                    )
                  })}
                </div>
              )}
              {showAiEmpty && (
                <div className="px-2 pb-1">
                  <div className="empty-tile">
                    <Sparkles size={18} strokeWidth={1.75} className="text-ink-fg-3" aria-hidden />
                    <div className="text-aux text-ink-fg-1">{t('palette.ai.emptyTitle')}</div>
                    <div className="text-meta text-ink-fg-3">{t('palette.ai.emptyHint')}</div>
                  </div>
                </div>
              )}
            </>
          )}

          {showEmailGroup && (
            <>
              <GroupHead
                title={t('palette.groups.email')}
                count={failed.email ? undefined : dedupedHits.length}
                busy={emailBusy}
                busyLabel={t('palette.searching')}
              />
              {failed.email ? (
                <div className="px-2">
                  <EmailSearchFailedTile {...failedProps('email', aiHits.length)} />
                </div>
              ) : dedupedHits.length > 0 ? (
                <div className="space-y-px">
                  {dedupedHits.map((h, i) => {
                    const flatOffset = aiHits.length + i
                    const idx = FLAT_BASE + flatOffset
                    return (
                      <EmailHitRow
                        key={h.internal_id}
                        hit={h}
                        flatIdx={idx}
                        selected={flatOffset === highlight}
                        setHighlight={onRowHighlight}
                        queryTerms={queryTerms}
                        onActivate={() => onActivateHit(h)}
                      />
                    )
                  })}
                </div>
              ) : (
                <div className="px-2">
                  <div className="empty-tile">
                    {emailBusy ? (
                      <Loader2
                        size={18}
                        strokeWidth={1.75}
                        className="animate-spin text-ink-fg-3 motion-reduce:animate-none"
                        aria-hidden
                      />
                    ) : (
                      <SearchGlyph
                        size={18}
                        strokeWidth={1.75}
                        className="text-ink-fg-3"
                        aria-hidden
                      />
                    )}
                    <div className="text-aux text-ink-fg-1">
                      {emailBusy ? t('palette.searching') : t('palette.email.emptyTitle')}
                    </div>
                    {!emailBusy && (
                      <div className="text-meta text-ink-fg-3">{t('palette.email.emptyHint')}</div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}

      {activeTab === 'teams' && (
        <>
          <GroupHead
            title={t('palette.teams.title')}
            count={failed.teams ? undefined : teamsHits.length}
            busy={teamsBusy}
            busyLabel={t('palette.searching')}
          />
          <LibrarySearchWarnings warnings={teamsWarnings} className="px-2 pb-1 pt-0.5" />
          {failed.teams ? (
            <ProviderFailedRow {...failedProps('teams', 0)} />
          ) : teamsHits.length > 0 ? (
            <div className="space-y-px">
              {teamsHits.map((hit, i) => {
                const idx = FLAT_BASE + i
                return (
                  <TeamsHitRow
                    key={`${hit.conversationId}:${hit.messageId}`}
                    hit={hit}
                    flatIdx={idx}
                    selected={i === highlight}
                    setHighlight={onRowHighlight}
                    queryTerms={queryTerms}
                    onActivate={() => onActivateTeamsHit(hit)}
                  />
                )
              })}
            </div>
          ) : teamsWarnings.length === 0 ? (
            <EmptyResultTile
              busy={teamsBusy}
              busyLabel={t('palette.searching')}
              emptyTitle={t('palette.teams.emptyTitle')}
              emptyHint={t('palette.teams.emptyHint')}
            />
          ) : null}
        </>
      )}

      {activeTab === 'library' && (
        <>
          <GroupHead
            title={t('library.search.groupTitle')}
            count={failed.library ? undefined : libraryHits.length}
            busy={libraryBusy}
            busyLabel={t('palette.searching')}
          />
          <LibrarySearchWarnings warnings={libraryWarnings} className="px-2 pb-1 pt-0.5" />
          {failed.library ? (
            <ProviderFailedRow {...failedProps('library', 0)} />
          ) : libraryHits.length > 0 ? (
            <div className="space-y-px">
              {libraryHits.map((file, i) => {
                const idx = FLAT_BASE + i
                return (
                  <LibraryHitRow
                    key={file.id}
                    hit={file}
                    flatIdx={idx}
                    selected={i === highlight}
                    setHighlight={onRowHighlight}
                    queryTerms={queryTerms}
                    onActivate={() => onActivateLibraryFile(file.id)}
                  />
                )
              })}
            </div>
          ) : libraryWarnings.length === 0 ? (
            <EmptyResultTile
              busy={libraryBusy}
              busyLabel={t('palette.searching')}
              emptyTitle={t('library.search.empty')}
              emptyHint={t('library.search.emptyHint')}
            />
          ) : null}
        </>
      )}

      {activeTab === 'matters' && (
        <>
          <GroupHead
            title={t('palette.matters.title')}
            count={failed.matter ? undefined : matterHits.length}
            busy={mattersBusy}
            busyLabel={t('palette.searching')}
          />
          {failed.matter ? (
            <ProviderFailedRow {...failedProps('matter', 0)} />
          ) : matterHits.length > 0 ? (
            <div className="space-y-px">
              {matterHits.map((matter, i) => {
                const idx = FLAT_BASE + i
                return (
                  <MatterHitRow
                    key={matter.public_id}
                    matter={matter}
                    flatIdx={idx}
                    selected={i === highlight}
                    setHighlight={onRowHighlight}
                    queryTerms={queryTerms}
                    onActivate={() => onActivateMatter(matter)}
                  />
                )
              })}
            </div>
          ) : (
            <EmptyResultTile
              busy={mattersBusy}
              busyLabel={t('palette.searching')}
              emptyTitle={t('palette.matters.emptyTitle')}
              emptyHint={t('palette.matters.emptyHint')}
            />
          )}
        </>
      )}

      {activeTab === 'contacts' && (
        <>
          <GroupHead
            title={t('palette.contacts.title')}
            count={failed.contact ? undefined : contactHits.length}
            busy={contactsBusy}
            busyLabel={t('palette.searching')}
          />
          {failed.contact ? (
            <ProviderFailedRow {...failedProps('contact', 0)} />
          ) : contactHits.length > 0 ? (
            <>
              <div className="space-y-px">
                {contactHits.map((contact, i) => {
                  const idx = FLAT_BASE + i
                  return (
                    <PersonHitRow
                      key={contact.id}
                      contact={contact}
                      flatIdx={idx}
                      selected={i === highlight}
                      setHighlight={onRowHighlight}
                      queryTerms={queryTerms}
                      onActivate={() => onActivateContact(contact)}
                    />
                  )
                })}
              </div>
              {contactOverflow > 0 && (
                <div className="px-2 pb-1 pt-0.5 text-[10px] text-ink-fg-3">
                  {t('palette.contacts.moreMatches', { n: contactOverflow })}
                </div>
              )}
            </>
          ) : (
            <EmptyResultTile
              busy={contactsBusy}
              busyLabel={t('palette.searching')}
              emptyTitle={t('palette.contacts.emptyTitle')}
              emptyHint={t('palette.contacts.emptyHint')}
            />
          )}
        </>
      )}
    </ul>
  )
}
