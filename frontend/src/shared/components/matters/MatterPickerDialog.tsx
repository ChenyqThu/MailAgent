// 「添加到事项…」：从别的对象（资料库文件、邮件附件）出发，挑一个事项把它作为资料挂进去。
//
// 与 `MatterLinkPopover` 方向相同（对象 → 事项），但那个长在邮件侧、写的是邮件资源；这里写的
// 是 `kind='file'` 的资料，键由调用方给（`library:{id}` 或 `attachment:{id}`）。候选列表与
// 那个浮层共用同一份查询缓存（同一个 key、同样的参数）。

import { useId, useMemo, useState, type KeyboardEvent, type ReactElement } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Loader2, Search } from 'lucide-react'

import type { Matter } from '@shared/api/types/matter'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { useDebouncedValue } from '@shared/hooks/useDebouncedValue'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { qk } from '@shared/lib/queryKeys'

import { useMattersApi } from './hooks'
import { mergeMatterResourceLinkHits } from './matterResource'
import { isMatterStaleError, refreshMatter, useMatterMutation } from './matterMutation'
import { toastMatterFailure } from './matterWriteErrorText'
import { useMatterUndoToast } from './useMatterUndoToast'

const SEARCH_DEBOUNCE_MS = 200

export interface MatterPickerDialogProps {
  open: boolean
  onOpenChange(open: boolean): void
  /** 要挂进事项的资料。`externalKey` 是 `library:{id}`（库内文件）或 `attachment:{id}`
   *  （邮件附件）；`title` 是显示名，一般是文件名。 */
  resource: { externalKey: string; title: string }
}

export function MatterPickerDialog({
  open,
  onOpenChange,
  resource
}: MatterPickerDialogProps): ReactElement {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent dismiss="free" className="w-[480px]">
        <DialogHeader>
          <DialogTitle>{t('matters.picker.title')}</DialogTitle>
          <DialogDescription>
            {t('matters.picker.desc', { name: resource.title })}
          </DialogDescription>
        </DialogHeader>
        {/* 关上就卸载：下次打开从空的搜索词和第一项开始。 */}
        {open ? <PickerBody resource={resource} onDone={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function PickerBody({
  resource,
  onDone
}: {
  resource: MatterPickerDialogProps['resource']
  onDone(): void
}): ReactElement {
  const { t } = useTranslation()
  const api = useMattersApi()
  const queryClient = useQueryClient()
  const pushUndoToast = useMatterUndoToast()
  const listId = useId()
  const [search, setSearch] = useState('')
  const q = useDebouncedValue(search, SEARCH_DEBOUNCE_MS).trim()
  const [activeId, setActiveId] = useState<string | null>(null)

  const lookupKeys = useMemo(() => [resource.externalKey], [resource.externalKey])
  const lookup = useQuery({
    queryKey: qk.matters.resourceLookup('mailagent', lookupKeys),
    queryFn: () => api.lookupResourceLinks('mailagent', lookupKeys),
    staleTime: 10_000
  })
  const linkedIds = useMemo(
    () => new Set(mergeMatterResourceLinkHits(lookup.data, lookupKeys).map((m) => m.publicId)),
    [lookup.data, lookupKeys]
  )
  // 没有搜索词时是最近更新的事项（列表默认按更新时间倒序）。
  const matters = useQuery({
    queryKey: qk.matters.captureCandidates(q),
    queryFn: () => api.list({ q: q || undefined, limit: q ? 20 : 12 }),
    staleTime: 15_000
  })
  const candidates = (matters.data?.items ?? []).filter(
    (matter) => !['done', 'canceled'].includes(matter.status)
  )
  const pickable = candidates.filter((matter) => !linkedIds.has(matter.public_id))
  // 高亮项不在当前列表里（换了搜索词、刚被关联）时落到第一项。
  const active = pickable.find((matter) => matter.public_id === activeId) ?? pickable.at(0) ?? null

  const link = useMatterMutation({
    matterId: (matter: Matter) => matter.public_id,
    mutationFn: async (matter: Matter) => {
      const input = {
        provider: 'mailagent',
        kind: 'file' as const,
        external_key: resource.externalKey,
        title: resource.title,
        confirmed: true
      }
      const reason = resource.externalKey.startsWith('attachment:')
        ? 'user_linked_attachment_from_preview'
        : 'user_linked_library_file_from_preview'
      try {
        return await api.linkResource(matter.public_id, input, {
          expectedVersion: matter.version,
          reason
        })
      } catch (error) {
        // 列表里的版本号可能已经旧了（事项在别处刚被改过）：取一次最新的再试。
        if (!isMatterStaleError(error)) throw error
        const latest = (await api.get(matter.public_id)).matter.version
        return api.linkResource(matter.public_id, input, { expectedVersion: latest, reason })
      }
    },
    onSuccess: (result, matter) => {
      // 预览面的「关联事项」读的就是这份反查缓存。
      void queryClient.invalidateQueries({
        queryKey: qk.matters.resourceLookup('mailagent', lookupKeys)
      })
      void refreshMatter(queryClient, matter.public_id)
      pushUndoToast(
        t('matters.capture.addedToast', { title: matter.title }),
        result,
        matter.public_id,
        () =>
          void queryClient.invalidateQueries({
            queryKey: qk.matters.resourceLookup('mailagent', lookupKeys)
          })
      )
      onDone()
    },
    onError: (error, matter) =>
      toastMatterFailure(t('matters.picker.linkFailed', { title: matter.title }), error, t)
  })

  const pick = (matter: Matter): void => {
    if (link.isPending || linkedIds.has(matter.public_id)) return
    link.mutate(matter)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (pickable.length === 0) return
      const at = active === null ? -1 : pickable.indexOf(active)
      const step = event.key === 'ArrowDown' ? 1 : -1
      const next = pickable[(at + step + pickable.length) % pickable.length]
      setActiveId(next.public_id)
      document
        .getElementById(optionId(listId, next.public_id))
        ?.scrollIntoView({ block: 'nearest' })
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (active !== null) pick(active)
    }
  }

  return (
    <div className="space-y-2">
      <label className="flex h-8 items-center gap-2 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2.5">
        <Search size={13} aria-hidden className="shrink-0 text-ink-fg-3" />
        <input
          data-autofocus
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={active === null ? undefined : optionId(listId, active.public_id)}
          aria-label={t('matters.capture.search')}
          placeholder={t('matters.capture.search')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={onKeyDown}
          className="min-w-0 flex-1 bg-transparent text-aux text-ink-fg outline-none placeholder:text-ink-fg-3"
        />
      </label>
      <div className="text-aux text-ink-fg-3">
        {t(q === '' ? 'matters.picker.recent' : 'matters.picker.results')}
      </div>
      {matters.isPending ? (
        <div className="flex justify-center py-6">
          <Loader2 size={14} aria-hidden className="animate-spin text-ink-fg-3" />
        </div>
      ) : matters.isError ? (
        <QueryErrorState
          title={t('matters.capture.candidatesFailed')}
          error={matters.error}
          retrying={matters.isFetching}
          onRetry={() => void matters.refetch()}
        />
      ) : candidates.length === 0 ? (
        <p className="py-6 text-center text-aux text-ink-fg-3">
          {t(q === '' ? 'matters.capture.noCandidates' : 'matters.picker.noMatch')}
        </p>
      ) : (
        <ul
          id={listId}
          role="listbox"
          aria-label={t('matters.picker.listAria')}
          className="max-h-[320px] space-y-0.5 overflow-y-auto"
        >
          {candidates.map((matter) => {
            const linked = linkedIds.has(matter.public_id)
            const pending = link.isPending && link.variables?.public_id === matter.public_id
            return (
              // 焦点留在搜索框里，键盘经 aria-activedescendant 选；这里只接鼠标。
              <li
                key={matter.public_id}
                id={optionId(listId, matter.public_id)}
                role="option"
                aria-selected={active?.public_id === matter.public_id}
                aria-disabled={linked || link.isPending || undefined}
                aria-busy={pending || undefined}
                onMouseMove={() => {
                  if (!linked) setActiveId(matter.public_id)
                }}
                onClick={() => pick(matter)}
                className={cn(
                  'flex cursor-pointer items-center gap-2 rounded-[var(--r-ctl)] px-2.5 py-2',
                  active?.public_id === matter.public_id && 'bg-ink-3',
                  linked && 'cursor-default opacity-60'
                )}
              >
                {pending ? (
                  <Loader2 size={12} aria-hidden className="shrink-0 animate-spin text-ink-fg-3" />
                ) : null}
                <span className="shrink-0 rounded-full bg-ink-4 px-1.5 py-0.5 text-aux text-ink-fg-2">
                  {enumLabel(t, 'matters.status', matter.status, { onUnknown: 'generic' }).text}
                </span>
                <span className="min-w-0 flex-1 truncate text-aux text-ink-fg">{matter.title}</span>
                {linked ? (
                  <span className="shrink-0 text-aux text-ink-fg-3">
                    {t('matters.picker.alreadyLinked')}
                  </span>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function optionId(listId: string, publicId: string): string {
  return `${listId}-${publicId}`
}
