// 助手交回来的结果：总结全文、写进了什么、没写进去的和原因，以及撤销和看完整过程。
//
// 回信写好了的，正文在上面的决策卡里，这里只提一句。

import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type {
  MatterItem,
  MatterItemDispatch,
  MatterResourceListItem,
  MatterUpdateDropped,
  MatterUpdateOutcome,
  MatterUpdateWrite
} from '@shared/api/types/matter'
import { TranslatedBody } from '@shared/components/email/TranslatedBody'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { enumLabel } from '@shared/lib/enumLabel'
import { qk } from '@shared/lib/queryKeys'

import { useMattersApi } from '../hooks'
import { useItemRunSessions } from './useItemRunSessions'
import { keptText, undoableResultOf, useUndoTaskResult } from './useUndoTaskResult'

/** 服务端的剔除原因 → 说明。表里没有的只说没通过检查。 */
const REASON_TEXT: Readonly<Record<string, string>> = {
  reply_not_sent_yet: 'replyNotSent',
  action_target_outside_dispatch: 'outsideTask',
  change_kind_not_allowed_for_item_run: 'outsideTask',
  action_target_missing: 'targetMissing',
  fact_without_source: 'factWithoutSource',
  resource_key_invalid: 'resourceKey',
  resource_provider_not_allowed: 'resourceProvider',
  resource_kind_not_allowed: 'resourceProvider',
  resource_not_found: 'resourceNotFound',
  resource_spec_invalid: 'resourceSpec',
  timestamp_not_epoch_ms: 'badTime',
  progress_spec_missing: 'incomplete',
  progress_title_missing: 'incomplete'
}

export interface TaskResultProps {
  matterId: string
  item: MatterItem
  dispatch: MatterItemDispatch
  updateId: number
  busy: boolean
  resources: readonly MatterResourceListItem[]
  onOpenResource(item: MatterResourceListItem): void
  /** 打开新加的那条任务；已经不在了就没有 */
  taskOpener(itemId: number): (() => void) | undefined
}

export function TaskResult({
  matterId,
  item,
  dispatch,
  updateId,
  busy,
  resources,
  onOpenResource,
  taskOpener
}: TaskResultProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const api = useMattersApi()
  const query = useQuery({
    queryKey: [...qk.matters.detail(matterId), 'update', updateId],
    queryFn: () => api.getUpdate(matterId, updateId)
  })
  const sessions = useItemRunSessions(item.id, true)
  const undo = useUndoTaskResult(matterId)
  const undoId = undoableResultOf(dispatch)
  const sessionId = sessions.sessionIdOf(dispatch)
  const outcome = query.data?.outcome
  const undone = outcome?.undone_kept

  return (
    <section aria-label={t('matters.tasks.result.title')} data-task-result={updateId}>
      <h3 className="mb-1.5 text-aux text-ink-fg-3">{t('matters.tasks.result.title')}</h3>
      {query.isPending ? (
        <p role="status" className="text-aux text-ink-fg-3">
          {t('common.loading')}
        </p>
      ) : query.isLoadingError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-aux text-fail">
          {t('matters.tasks.result.loadFailed')}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            pending={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {t('common.reload')}
          </Button>
        </div>
      ) : (
        <div className="space-y-2.5">
          {query.data?.summary ? (
            <div className="[&_.mail-body]:text-body [&_.mail-body]:leading-relaxed [&_.mail-body_p:last-child]:mb-0 [&_.mail-body_p]:mb-2">
              <TranslatedBody text={query.data.summary} />
            </div>
          ) : null}
          {dispatch.state === 'proposed' ? (
            <p className="text-aux text-ink-fg-2">{t('matters.tasks.result.notYet')}</p>
          ) : null}
          {undone ? (
            <p className="text-aux text-ink-fg-2">
              {[t('matters.tasks.result.undone'), keptText(undone, t, i18n.language || 'zh-CN')]
                .filter(Boolean)
                .join(' · ')}
            </p>
          ) : outcome ? (
            <Written
              outcome={outcome}
              resources={resources}
              onOpenResource={onOpenResource}
              taskOpener={taskOpener}
            />
          ) : null}
          {outcome && outcome.dropped.length > 0 ? <Dropped entries={outcome.dropped} /> : null}
        </div>
      )}
      {undoId !== null || sessionId !== null ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {undoId !== null ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              aria-label={t('matters.tasks.undoResult', { title: item.title })}
              disabled={busy}
              pending={undo.pending}
              onClick={() => undo.undo(item, undoId)}
            >
              {t('matters.tasks.undo')}
            </Button>
          ) : null}
          {sessionId !== null ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => sessions.open(sessionId)}
            >
              {t('matters.tasks.result.openRun')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

interface Line {
  id: string
  text: string
  names?: { title: string | null; open: (() => void) | undefined }[]
}

function Written({
  outcome,
  resources,
  onOpenResource,
  taskOpener
}: { outcome: MatterUpdateOutcome } & Pick<
  TaskResultProps,
  'resources' | 'onOpenResource' | 'taskOpener'
>): React.ReactElement | null {
  const { t, i18n } = useTranslation()
  const of = (...kinds: string[]): MatterUpdateWrite[] =>
    outcome.writes.filter(({ kind }) => kinds.includes(kind))
  const written = new Set(of('item_updated').flatMap(({ fields }) => fields))
  // 改状态时完成时间会跟着变，不单独说。
  if (written.has('status')) written.delete('completed_at')
  const fields = [...written].map((field) =>
    field === 'description'
      ? t('matters.item.description')
      : enumLabel(t, 'matters.eventField', field, { onUnknown: 'generic' }).text
  )
  const created = of('item_created')
  const progress = of('progress_added')
  const linked = [
    ...new Map(
      of('resource_linked', 'resource_updated').map((row) => [row.resource_id, row])
    ).values()
  ]
  const resourceOpener = (id: number | null): (() => void) | undefined => {
    const row = resources.find(({ resource }) => resource.id === id)
    return row && (() => onOpenResource(row))
  }

  const lines: Line[] = []
  if (fields.length > 0) {
    const what = new Intl.ListFormat(i18n.language || 'zh-CN').format(fields)
    lines.push({ id: 'fields', text: t('matters.tasks.result.fields', { what }) })
  }
  if (created.length > 0) {
    lines.push({
      id: 'created',
      text: t('matters.tasks.result.created', { count: created.length }),
      names: created.map(({ title, item_id: id }) => ({
        title,
        open: id === null ? undefined : taskOpener(id)
      }))
    })
  }
  if (progress.length > 0) {
    lines.push({
      id: 'progress',
      text: t('matters.tasks.result.progress', { count: progress.length }),
      names: progress.map(({ title }) => ({ title, open: undefined }))
    })
  }
  if (linked.length > 0) {
    lines.push({
      id: 'linked',
      text: t('matters.tasks.result.linked', { count: linked.length }),
      names: linked.map(({ title, resource_id: id }) => ({ title, open: resourceOpener(id) }))
    })
  }
  if (outcome.reply_drafted) lines.push({ id: 'reply', text: t('matters.tasks.result.reply') })
  if (of('summary').length > 0) {
    lines.push({ id: 'summary', text: t('matters.tasks.result.summary') })
  }

  if (lines.length === 0) return null
  return (
    <div>
      <h4 className="text-aux text-ink-fg-3">{t('matters.tasks.result.written')}</h4>
      <ul className="mt-1 space-y-1 text-body text-ink-fg-1">
        {lines.map(({ id, text, names }) => (
          <li key={id} className="break-words">
            {text}
            {names ? (
              <ul className="pl-3 text-aux text-ink-fg-2">
                {names.map(({ title, open }, index) => (
                  <li key={index} className="break-words">
                    {open && title ? (
                      // eslint-disable-next-line mailagent/no-raw-control -- 清单里的文字链接，长标题要能换行，字号跟着这一行
                      <button
                        type="button"
                        onClick={open}
                        className="rounded-[var(--r-ctl)] text-left underline-offset-2 hover:text-ink-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
                      >
                        {title}
                      </button>
                    ) : (
                      (title ?? t('matters.tasks.result.untitled'))
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Dropped({ entries }: { entries: readonly MatterUpdateDropped[] }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div>
      <h4 className="text-aux text-ink-fg-3">{t('matters.tasks.result.dropped')}</h4>
      <ul className="mt-1 space-y-1 text-body text-ink-fg-1">
        {entries.map(({ reason, label }, index) => (
          <li key={index} className="break-words">
            {/* 没标成完成说的就是这条任务，不用再写一遍它的标题 */}
            {label && reason !== 'reply_not_sent_yet' ? <span>{label}</span> : null}
            {reason ? (
              <span className="block text-aux text-ink-fg-2">
                <HoverTip asChild multiline text={reason}>
                  <span tabIndex={0}>
                    {t(`matters.tasks.result.reason.${REASON_TEXT[reason] ?? 'other'}`)}
                  </span>
                </HoverTip>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  )
}
