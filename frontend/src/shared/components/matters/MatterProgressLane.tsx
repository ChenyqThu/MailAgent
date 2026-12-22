import { createElement, useEffect, useMemo, useState } from 'react'
import type { TFunction } from 'i18next'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import {
  ChevronRight,
  History,
  Link2,
  Mail,
  Pencil,
  Plus,
  Save,
  Sparkles,
  SquareArrowOutUpRight,
  Trash2,
  X
} from 'lucide-react'

import { MATTER_PROGRESS_KINDS } from '@shared/api/types/matter'
import type {
  MatterEvent,
  MatterItem,
  MatterMutationResult,
  MatterProgress,
  MatterProgressCreateInput,
  MatterProgressKind,
  MatterProgressPatchInput,
  MatterProgressRef
} from '@shared/api/types/matter'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { useDraft } from '@shared/hooks/useDraft'
import { useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'

import { useMattersApi } from './hooks'
import { dayLabelOf, groupByDay, type Translate } from './matterDayGroups'
import { DETAIL_TIMELINE_LIMIT, MatterAuditLogModal } from './MatterAuditLogModal'
import { MatterNarrativeBody } from './MatterNarrativeBody'
import { isEnterKey, isEscapeKey, isSubmitKey } from './matterKeys'
import { mcpActorName } from './matterTimelineModel'
import {
  clearMatterEditDraft,
  progressDraftKey,
  readMatterEditDraft
} from './detail/matterEditDrafts'
import { mergeProgress } from './detail/matterTasks'
import { refreshMatter, useMatterMutation } from './matterMutation'
import { MATTER_PROGRESS_KIND_ICONS, MATTER_PROGRESS_KIND_TONE_CLASS } from './matterProgressVocab'
import { MATTER_ITEM_KIND_ICONS, MATTER_ITEM_KIND_TEXT_CLASS } from './matterVocab'
import { useMatterUndoToast } from './useMatterUndoToast'
import { toastMatterFailure } from './matterWriteErrorText'

const ROW_ICON_BUTTON =
  'grid size-6 place-items-center rounded-[var(--r-ctl)] text-ink-fg-3 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-40'

/**
 * 事项页右侧的「进展」面板 —— **curated lane**（task 08-25）。
 *
 * owner 原话：「进展默认不把操作日志记录进来，交由用户自己记录，并开放进展的编辑权限给
 * agents，核心是把这个事情的目标、关键进展、关键信号、里程碑等事情记录下来，要的是事情的
 * 发展脉络」。所以这一层的数据是 `matter_progress` 行，**不再**是 38 类 `matter_event` 的
 * 降级映射：
 *   · 没有条目就是空态 + 引导，**不回落**到事件视图（回落等于这次改动没发生）；
 *   · 事件那一路整体搬进操作日志弹窗（`MatterAuditLogModal`），入口仍在这一屏的
 *     脚注—— 「只追加、可追溯」是那套东西的立身之本，收进弹窗 ≠ 删掉。
 *
 * 写入方三条，姿态各异：用户在这里直写（下面的 composer）· 事项对话里 agent 走
 * `matter_progress_mutate`（HITL）· 定时跟进 run **只有提案通道**（红线：它拿不到写工具）。
 * 三条都经服务端同一个写面，每次写都往 `matter_event` 追一条审计事件 —— 所以进展的维护
 * 痕迹在操作日志里天然看得见。
 */
export function MatterProgressLane({
  matterId,
  matterVersion,
  entries,
  items = [],
  busyItemIds,
  events,
  locale,
  composerOpen,
  onComposerOpenChange: setComposerOpen,
  onRenameItem,
  onDeleteItem
}: {
  matterId: string
  /** 乐观锁基线 = 渲染这一刻的 `matter.version`（同详情页其余写路径）。 */
  matterVersion: number
  /** 服务端已按**叙事时间**倒序（`happened_at DESC, id DESC`），软删的不在里面。 */
  entries: readonly MatterProgress[]
  /** 本事项的条目，这里只取里程碑、决策和记录，和进展排在一起。 */
  items?: readonly MatterItem[]
  busyItemIds?: ReadonlySet<number>
  /** 详情带来的最近一页事件（最多 DETAIL_TIMELINE_LIMIT 条）；更早的由操作日志弹窗分页读。 */
  events: readonly MatterEvent[]
  locale: string
  /** 记一条进展的输入区是否打开。由详情页持有：⌘K 的「记一笔」要直接打开它。 */
  composerOpen: boolean
  onComposerOpenChange: (open: boolean) => void
  /** 写入失败时 reject，编辑框据此留着。失败提示由调用方给。 */
  onRenameItem?(item: MatterItem, title: string): Promise<unknown>
  onDeleteItem?(item: MatterItem): void
}): React.ReactElement {
  const { t } = useTranslation()
  const translate = t as unknown as Translate
  const api = useMattersApi()
  const queryClient = useQueryClient()
  const pushUndoToast = useMatterUndoToast()
  const [auditOpen, setAuditOpen] = useState(false)
  // 切走前正在改的那条还有没保存的内容：回来时直接接着改。
  const [editingId, setEditingId] = useState<number | null>(
    () =>
      entries.find(
        (entry) => readMatterEditDraft(progressDraftKey(matterId, entry.id)) !== undefined
      )?.id ?? null
  )
  const newDraftKey = progressDraftKey(matterId, 'new')
  // 「今天/昨天」的基准挂载时冻结（react-hooks/purity：render 期间不许调 Date.now()）。
  const [now] = useState(() => Date.now())

  const refresh = (): Promise<void> => refreshMatter(queryClient, matterId)

  const addProgress = useMatterMutation({
    matterId,
    mutationFn: (input: MatterProgressCreateInput) =>
      api.createProgress(matterId, input, { expectedVersion: matterVersion }),
    onSuccess: async () => {
      clearMatterEditDraft(newDraftKey)
      setComposerOpen(false)
      await refresh()
    },
    onError: (error) => toastMatterFailure(t('matters.toast.saveFailed'), error, t)
  })

  const editProgress = useMatterMutation({
    matterId,
    mutationFn: ({ id, patch }: { id: number; patch: MatterProgressPatchInput }) =>
      api.patchProgress(matterId, id, patch, { expectedVersion: matterVersion }),
    onSuccess: async (_result, { id }) => {
      clearMatterEditDraft(progressDraftKey(matterId, id))
      setEditingId(null)
      await refresh()
    },
    onError: (error) => toastMatterFailure(t('matters.toast.saveFailed'), error, t)
  })

  const removeProgress = useMatterMutation({
    matterId,
    mutationFn: (id: number) =>
      api.deleteProgress(matterId, id, { expectedVersion: matterVersion }),
    onSuccess: async (result: MatterMutationResult) => {
      await refresh()
      // 软删 —— 服务端给得出反向 descriptor（restore），toast 上就有撤销。
      pushUndoToast(t('matters.progress.deleted'), result, matterId)
    },
    onError: (error) => toastMatterFailure(t('matters.toast.deleteFailed'), error, t)
  })

  const busy = addProgress.isPending || editProgress.isPending || removeProgress.isPending
  const days = useMemo(
    () => groupByDay(mergeProgress(entries, items), (entry) => entry.at),
    [entries, items]
  )

  return (
    <section>
      {!composerOpen && days.length > 0 ? (
        <HoverTip asChild shortcut="mattersProgress">
          <button
            type="button"
            onClick={() => {
              setEditingId(null)
              setComposerOpen(true)
            }}
            className="-ml-2 inline-flex h-7 items-center gap-1 rounded-[var(--r-ctl)] px-2 text-meta text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
          >
            <Plus size={12} />
            {t('matters.progress.add')}
          </button>
        </HoverTip>
      ) : null}

      {composerOpen ? (
        <ProgressComposer
          draftKey={newDraftKey}
          busy={addProgress.isPending}
          onCancel={() => {
            clearMatterEditDraft(newDraftKey)
            setComposerOpen(false)
          }}
          onSubmit={(draft) => addProgress.mutate(draft)}
        />
      ) : null}

      {days.map((day) => (
        <div key={day.key} data-testid="matter-progress-day" className="mt-1.5">
          {/* 天分组头（设计 progress.jsx:179-184）：标签 + 发丝线 + 条数。 */}
          <div className="flex items-center gap-2 px-0.5 pb-0.5 pt-1.5">
            <span className="text-meta font-medium text-ink-fg-2">
              {dayLabelOf(day.at, now, locale, translate)}
            </span>
            <span aria-hidden className="h-px flex-1 bg-ink-border-soft" />
            <span className="text-micro text-ink-fg-3">
              {t('matters.timeline.dayCount', { count: day.rows.length })}
            </span>
          </div>
          {/* 一条贯穿竖线 + 每条一个按 kind 定色的圆节点。竖线 left 16px = 节点半径 12.5 +
              pl-1 的 4px，正好穿过圆心；节点用 bg-ink-0 盖住线。 */}
          <div className="relative pl-1">
            <span aria-hidden className="absolute bottom-3 left-4 top-3 w-px bg-ink-border" />
            {day.rows.map((merged) => {
              if (merged.from === 'item') {
                const item = merged.row
                return (
                  <ProgressItemRow
                    key={merged.key}
                    item={item}
                    busy={busyItemIds?.has(item.id) === true}
                    locale={locale}
                    onRename={(title) => onRenameItem?.(item, title) ?? Promise.resolve()}
                    onDelete={() => onDeleteItem?.(item)}
                  />
                )
              }
              const entry = merged.row
              return editingId === entry.id ? (
                <ProgressComposer
                  key={merged.key}
                  entry={entry}
                  draftKey={progressDraftKey(matterId, entry.id)}
                  busy={editProgress.isPending}
                  onCancel={() => {
                    clearMatterEditDraft(progressDraftKey(matterId, entry.id))
                    setEditingId(null)
                  }}
                  onSubmit={(patch) => editProgress.mutate({ id: entry.id, patch })}
                />
              ) : (
                <ProgressRow
                  key={merged.key}
                  entry={entry}
                  busy={busy}
                  locale={locale}
                  t={translate}
                  onEdit={() => {
                    setComposerOpen(false)
                    setEditingId(entry.id)
                  }}
                  onDelete={() => removeProgress.mutate(entry.id)}
                />
              )
            })}
          </div>
        </div>
      ))}

      {days.length === 0 && !composerOpen ? (
        <EmptyState
          title={t('matters.progress.empty')}
          hint={t('matters.progress.emptyHint')}
          action={
            <button
              type="button"
              onClick={() => setComposerOpen(true)}
              className="rounded-[var(--r-ctl)] border border-ink-border px-3 py-2 text-body hover:bg-ink-3"
            >
              <Plus size={13} className="mr-1 inline" />
              {t('matters.progress.add')}
            </button>
          }
        />
      ) : null}

      {/* 操作日志脚注（设计 progress.jsx:192-198）：计数说的是**全部事件**，与弹窗内容一致。 */}
      <div className="mt-3 flex items-center gap-2 border-t border-ink-border-soft pt-2.5">
        <History size={12} className="shrink-0 text-ink-fg-3" />
        <span className="min-w-0 flex-1 text-meta text-ink-fg-3">
          {t(
            events.length >= DETAIL_TIMELINE_LIMIT
              ? 'matters.timeline.auditFooterRecent'
              : 'matters.timeline.auditFooter',
            { count: events.length }
          )}
        </span>
        <button
          type="button"
          onClick={() => setAuditOpen(true)}
          className="inline-flex shrink-0 items-center gap-1 rounded-[var(--r-ctl)] px-1.5 py-1 text-meta text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
        >
          {t('matters.timeline.auditOpen')}
          <ChevronRight size={11} />
        </button>
      </div>

      <MatterAuditLogModal
        matterId={matterId}
        open={auditOpen}
        events={events}
        locale={locale}
        onOpenChange={setAuditOpen}
      />
    </section>
  )
}

function ProgressRow({
  entry,
  busy,
  locale,
  t,
  onEdit,
  onDelete
}: {
  entry: MatterProgress
  busy: boolean
  locale: string
  t: Translate
  onEdit(): void
  onDelete(): void
}): React.ReactElement {
  // 🔴 成员索引而不是查表函数：eslint `react-hooks/static-components` 不接受
  // `const Icon = someFn(...)`（同 matterVocab.ts 的先例）；`createElement` 绕开的是写法。
  const icon = createElement(MATTER_PROGRESS_KIND_ICONS[entry.kind], { size: 12 })
  const mcpActor = mcpActorName(entry.actor_id)
  const microCls = useCjkMonoSwap('text-micro')
  return (
    <div className="relative flex gap-[11px] py-[7px]" data-testid="matter-progress-entry">
      {/* D13 —— 圆底只为盖住贯穿竖线，**不描边**。 */}
      <span
        className={cn(
          'z-[1] grid size-[25px] shrink-0 place-items-center rounded-full bg-ink-0',
          MATTER_PROGRESS_KIND_TONE_CLASS[entry.kind]
        )}
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="flex items-start gap-1.5">
          {/* 主句（设计 ProgressEntry：13.5/500）—— 一条进展先让人读懂发生了什么。 */}
          <div className="min-w-0 flex-1 text-body font-medium leading-[1.5] text-ink-fg">
            {entry.title}
          </div>
          <span className="inline-flex shrink-0 items-center gap-0.5">
            <HoverTip asChild text={t('matters.progress.edit')}>
              <button
                type="button"
                disabled={busy}
                onClick={onEdit}
                aria-label={t('matters.progress.edit')}
                className="rounded-[var(--r-ctl)] p-1 text-ink-fg-3 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-ink-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-40"
              >
                <Pencil size={12} />
              </button>
            </HoverTip>
            <HoverTip asChild text={t('matters.progress.delete')}>
              <button
                type="button"
                disabled={busy}
                onClick={onDelete}
                aria-label={t('matters.progress.delete')}
                className="rounded-[var(--r-ctl)] p-1 text-ink-fg-3 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-fail focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-40"
              >
                <Trash2 size={12} />
              </button>
            </HoverTip>
          </span>
        </div>
        {/* 正文紧跟主句、排在时间/来源那行**之前** —— 内容是第一等的，元信息才是脚注。
            `truncated` 恒 false：进展正文是原文，服务端不截（与事件 narrative 的摘录不同）。 */}
        {entry.body ? <MatterNarrativeBody text={entry.body} /> : null}
        {entry.refs.length > 0 ? <ProgressRefs refs={entry.refs} t={t} /> : null}
        <div className="mt-[3px] flex flex-wrap items-center gap-[7px]">
          <time className="font-mono text-micro text-ink-fg-3">
            {new Date(entry.happened_at).toLocaleString(locale)}
          </time>
          {mcpActor != null ? (
            <span className="text-micro text-ink-fg-3">
              · {t('matters.eventActor.mcp', { name: mcpActor })}
            </span>
          ) : entry.actor_kind === 'agent' ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-ai/10 px-1.5 py-0.5 text-micro text-ai">
              <Sparkles size={9} />
              {t('matters.timeline.agent')}
            </span>
          ) : (
            <span className={cn('text-ink-fg-3', microCls)}>
              ·{' '}
              {
                enumLabel(t as unknown as TFunction, 'matters.eventActor', entry.actor_kind, {
                  onUnknown: 'generic'
                }).text
              }
            </span>
          )}
          <span className={cn('text-ink-fg-3', microCls)}>
            · {t(`matters.progress.kind.${entry.kind}`)}
          </span>
        </div>
      </div>
    </div>
  )
}

/** 条目里的里程碑、决策和记录：没有进展那套正文和证据，能改标题和删除。 */
function ProgressItemRow({
  item,
  busy,
  locale,
  onRename,
  onDelete
}: {
  item: MatterItem
  busy: boolean
  locale: string
  onRename(title: string): Promise<unknown>
  onDelete(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const microCls = useCjkMonoSwap('text-micro')
  const [draft, setDraft] = useState<string | null>(null)
  const save = (): void => {
    const next = draft?.trim()
    if (busy) return
    if (!next || next === item.title) setDraft(null)
    else
      onRename(next).then(
        () => setDraft(null),
        () => undefined
      )
  }
  return (
    <div
      className="relative flex gap-[11px] py-[7px]"
      data-testid="matter-progress-item"
      data-item={item.id}
    >
      <span
        className={cn(
          'z-[1] grid size-[25px] shrink-0 place-items-center rounded-full bg-ink-0',
          MATTER_ITEM_KIND_TEXT_CLASS[item.kind]
        )}
      >
        {createElement(MATTER_ITEM_KIND_ICONS[item.kind], { size: 12 })}
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="flex items-start gap-1.5">
          {draft !== null ? (
            <Input
              autoFocus
              value={draft}
              disabled={busy}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (isEnterKey(event)) save()
                if (isEscapeKey(event)) {
                  event.stopPropagation()
                  setDraft(null)
                }
              }}
              aria-label={t('matters.item.editTitle')}
              className="h-7 min-w-0 flex-1 px-2 text-body"
            />
          ) : (
            <>
              <div className="min-w-0 flex-1 text-body font-medium leading-[1.5] text-ink-fg">
                {item.title}
              </div>
              <span className="inline-flex shrink-0 items-center gap-0.5">
                <HoverTip asChild text={t('matters.item.editTitle')}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setDraft(item.title)}
                    aria-label={t('matters.item.editTitle')}
                    className={ROW_ICON_BUTTON}
                  >
                    <Pencil size={12} />
                  </button>
                </HoverTip>
                <HoverTip asChild text={t('matters.item.deleteItem')}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={onDelete}
                    aria-label={t('matters.item.deleteItem')}
                    className={cn(ROW_ICON_BUTTON, 'hover:text-fail')}
                  >
                    <Trash2 size={12} />
                  </button>
                </HoverTip>
              </span>
            </>
          )}
        </div>
        {item.description ? <MatterNarrativeBody text={item.description} /> : null}
        <div className="mt-[3px] flex flex-wrap items-center gap-[7px]">
          <time className="font-mono text-micro text-ink-fg-3">
            {new Date(item.created_at).toLocaleString(locale)}
          </time>
          <span className={cn('text-ink-fg-3', microCls)}>
            · {t(`matters.item.kinds.${item.kind}`)}
          </span>
        </div>
      </div>
    </div>
  )
}

/**
 * 证据链（`refs`）。
 *
 * 🔴 形状**认不出就不猜**：服务端的归一层有意宽松（只保证是对象 + `type` 非空），所以这里
 * 只对能确定的形态给出可点的入口 —— 目前只有 `url`。email / resource 引用要跳到目标需要
 * 另一套解析（message_id ≠ 本地 internal_id），在没有那条链路之前渲染成**不可点**的标签
 * 比渲染一个点了报错的链接诚实。
 */
function ProgressRefs({
  refs,
  t
}: {
  refs: readonly MatterProgressRef[]
  t: Translate
}): React.ReactElement {
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {refs.map((ref, index) => {
        // 证据类型是开放的：认不出的原样显示，不猜。
        const label = enumLabel(t as unknown as TFunction, 'matters.progress.refKind', ref.type, {
          onUnknown: 'raw'
        }).text
        const url = typeof ref.url === 'string' && ref.url.length > 0 ? ref.url : null
        const className =
          'inline-flex max-w-full items-center gap-1 rounded-full border border-ink-border-soft px-1.5 py-0.5 text-micro text-ink-fg-3'
        const icon =
          ref.type === 'email' ? (
            <Mail size={9} className="shrink-0" />
          ) : url ? (
            <SquareArrowOutUpRight size={9} className="shrink-0" />
          ) : (
            <Link2 size={9} className="shrink-0" />
          )
        return url ? (
          <button
            key={`${ref.type}-${index}`}
            type="button"
            onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
            className={cn(
              className,
              'transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70'
            )}
          >
            {icon}
            <span className="min-w-0 truncate">{url}</span>
          </button>
        ) : (
          <span key={`${ref.type}-${index}`} className={className}>
            {icon}
            <span className="min-w-0 truncate">{label}</span>
          </span>
        )
      })}
    </div>
  )
}

interface ProgressDraft {
  kind: MatterProgressKind
  title: string
  body: string
}

/**
 * 新增 / 编辑一条进展。
 *
 * 有意只收 kind / 主句 / 正文三样：`happened_at` 新建时留空 = 服务端盖「现在」，编辑时**不动**
 * （补记历史时间是 agent 侧带 `happened_at` 的用法；这里加一个日期选择等于给最常见的
 * 「刚发生一件事」多一步）。`refs` 同理 —— 用户手填证据链没有可用的选取面，agent 才有。
 */
function ProgressComposer({
  entry,
  draftKey,
  busy,
  onCancel,
  onSubmit
}: {
  entry?: MatterProgress
  /** 没保存的内容按这个键暂存：切 tab、切事项再回来还在。保存成功或取消时由调用方清掉。 */
  draftKey: string
  busy: boolean
  onCancel(): void
  onSubmit(draft: MatterProgressCreateInput): void
}): React.ReactElement {
  const { t } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  const { draft: kept, save: saveDraft, clear: dropDraft } = useDraft<ProgressDraft>(draftKey)
  const [restored] = useState(() => kept)
  const [kind, setKind] = useState<MatterProgressKind>(restored?.kind ?? entry?.kind ?? 'progress')
  const [title, setTitle] = useState(restored?.title ?? entry?.title ?? '')
  const [body, setBody] = useState(restored?.body ?? entry?.body ?? '')
  const trimmed = title.trim()
  const dirty = title !== (entry?.title ?? '') || body !== (entry?.body ?? '')
  const changed = dirty || kind !== (entry?.kind ?? 'progress')
  useEffect(() => {
    if (changed) saveDraft({ kind, title, body } satisfies ProgressDraft)
    else dropDraft()
  }, [saveDraft, dropDraft, changed, kind, title, body])
  useKeymapPresence(['mattersSubmit'])

  const submit = (): void => {
    if (trimmed.length === 0 || busy) return
    onSubmit({ kind, title: trimmed, body: body.trim().length > 0 ? body.trim() : null })
  }
  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (isSubmitKey(event)) {
      event.preventDefault()
      submit()
    } else if (isEscapeKey(event)) {
      event.stopPropagation()
      if (dirty) event.currentTarget.blur()
      else onCancel()
    }
  }

  return (
    <div
      data-testid="matter-progress-composer"
      // 🔴 `relative z-[1]`：行内编辑时这张卡长在时间轴里，而贯穿竖线是 absolute（定位元素
      // 恒画在普通块的背景之上）—— 不抬层的话那条线会从卡片正文里穿过去。
      className="relative z-[1] my-1.5 space-y-2 rounded-[var(--r-card)] border border-ink-border-soft bg-ink-1 p-2.5"
    >
      {/* kind picker：五档一行。图标 + 名字一起出 —— 色/形就是这条进展在时间轴上的样子，
          选的时候先看见它，读的时候才对得上。 */}
      <div className="flex flex-wrap gap-1.5">
        {MATTER_PROGRESS_KINDS.map((value) => {
          const icon = createElement(MATTER_PROGRESS_KIND_ICONS[value], { size: 11 })
          const active = value === kind
          return (
            <button
              key={value}
              type="button"
              aria-pressed={active}
              onClick={() => setKind(value)}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 transition-colors duration-fast ease-standard focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
                metaCls,
                active
                  ? 'border-ink-border bg-ink-3 text-ink-fg'
                  : 'border-ink-border-soft text-ink-fg-2 hover:bg-ink-2'
              )}
            >
              <span className={MATTER_PROGRESS_KIND_TONE_CLASS[value]}>{icon}</span>
              {t(`matters.progress.kind.${value}`)}
            </button>
          )
        })}
      </div>
      <Input
        autoFocus
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (isEnterKey(event)) {
            event.preventDefault()
            submit()
          } else {
            onKeyDown(event)
          }
        }}
        aria-label={t('matters.progress.titleLabel')}
        placeholder={t('matters.progress.titlePlaceholder')}
        className="h-8 w-full px-2 text-body"
      />
      {restored ? (
        <p className={cn('text-ink-fg-3', metaCls)}>{t('matters.progress.draftRestored')}</p>
      ) : null}
      <textarea
        rows={2}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={onKeyDown}
        aria-label={t('matters.progress.bodyLabel')}
        placeholder={t('matters.progress.bodyPlaceholder')}
        className="w-full resize-y rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2 py-1.5 text-aux outline-none focus:border-coral/60"
      />
      <div className="flex justify-end gap-1.5">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex items-center gap-1 rounded-[var(--r-ctl)] px-2 py-1 text-meta text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
        >
          <X size={12} />
          {t('matters.actions.cancel')}
        </button>
        <HoverTip text={t('matters.actions.save')} shortcut="mattersSubmit">
          <button
            type="button"
            disabled={trimmed.length === 0 || busy}
            onClick={submit}
            className="inline-flex items-center gap-1 rounded-[var(--r-ctl)] bg-coral/100 px-2.5 py-1 text-meta font-medium text-accent-fg transition-opacity duration-fast disabled:opacity-50"
          >
            <Save size={12} />
            {t('matters.actions.save')}
          </button>
        </HoverTip>
      </div>
    </div>
  )
}
