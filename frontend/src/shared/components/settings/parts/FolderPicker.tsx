// 多文件夹同步 (P3) — 设置页「自定义文件夹同步」文件夹树选择器。
//
// 照 mockup ①(docs/mockups/multi-folder-sync/index.html §s1): 刷新按钮拉
// discover → 树形渲染 + 勾选框 + 邮件数 + 大文件夹提示 + 系统文件夹 lock 灰态 +
// 空态 + davmail 门控态 + 保存(setWhitelist)。没保存的改动在 folderDraft.ts。

import * as React from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { Folder, Loader2, RefreshCw, Server } from 'lucide-react'

import type { FolderDiscoverResult } from '@shared/api/types'
import type { ReorderItem } from '@shared/components/ui/DragReorderList'
import { envFlagOn } from '@shared/components/agents/shared'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { useMailApi } from '@shared/hooks/useMailApi'
import {
  commitDeferredFor,
  deferCommit,
  isDeferredHidden,
  useDeferredHidden
} from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { cn } from '@shared/lib/cn'
import { useEmailFilter } from '@shared/state/email-filter'
import { useEnvStore } from '@shared/state/env'
import { useRestartStore } from '@shared/state/restart'
import { toastFailure } from '@shared/lib/toastFailure'

import { UnsavedBar } from '../UnsavedBar'
import { rebaseFolderDraft, useFolderDraftStore, useFolderSyncGated } from './folderDraft'
import { FolderDeleteConfirmDialog, FolderSyncedOrderSection } from './FolderSyncedOrderSection'
import { FolderRow, type CleanupRowHandlers } from './FolderTreeRows'
import { SavedIndicator } from './SavedIndicator'
import { useSaveStatus } from './saveStatus'
import { useFolderManage } from './useFolderManage'

/** 清理本地副本在撤销窗口内先藏起提示行；条目是 imap_name。 */
const FOLDER_CLEANUP_HIDE_SCOPE = 'folder-cleanup'

/** 两份白名单逐位相同 —— **有序**比较, 仅调序也算变了 (数组序 = 侧边栏显示顺序)。 */
function sameSeq(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

/** 读单个 managed-env 值, 不订阅整个 store (仿 RemoteAccessTab.useEnvValue)。 */
function useEnvValue(key: string): string {
  return useEnvStore((s) =>
    s.state.status === 'ready' ? (s.state.snapshot.values[key] ?? '') : ''
  )
}

/** error.code accessor — ElectronApi/HttpApi 都在 Error 实例挂 .code。 */
function errorCode(e: unknown): string | undefined {
  if (typeof e === 'object' && e !== null && 'code' in e) {
    const c = (e as { code?: unknown }).code
    return typeof c === 'string' ? c : undefined
  }
  return undefined
}

export function FolderPicker(): React.ReactElement {
  const { t } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  const mailApi = useMailApi()
  const qc = useQueryClient()
  const markRestartRequired = useRestartStore((s) => s.markRestartRequired)

  // MAILAGENT_BACKEND env 值做乐观门控 (默认 applescript)。空 → 视作未知, 仍尝试
  // discover (远程 web 读不到本机 env, 靠 discover 的 400 兜底门控)。
  const envGated = useFolderSyncGated()

  const customMailbox = useEmailFilter((s) => s.customMailbox)
  const setView = useEmailFilter((s) => s.setView)

  const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(new Set())
  const [saving, setSaving] = React.useState(false)
  const [saveStatus, setSaveStatus] = useSaveStatus()

  // P5 — 本地副本清理提示。只问保存时移出同步的文件夹：保存前就清理会绕过「放弃」。
  const [unsyncedOnSave, setUnsyncedOnSave] = React.useState<ReadonlySet<string>>(new Set())
  const [cleanupDismissed, setCleanupDismissed] = React.useState<ReadonlySet<string>>(new Set())
  const cleanupHidden = useDeferredHidden(FOLDER_CLEANUP_HIDE_SCOPE)

  const discoverQuery = useQuery({
    queryKey: qk.folder.discover(),
    queryFn: () => mailApi.folder.discover({ counts: false, refresh: true }),
    enabled: !envGated,
    staleTime: 10 * 60_000,
    gcTime: 15 * 60_000,
    retry: false
  })
  const refresh = discoverQuery.refetch

  const discoverData = discoverQuery.data
  const dataUpdatedAt = discoverQuery.dataUpdatedAt

  const gated = errorCode(discoverQuery.error) === 'E_INVALID_ARG'
  const isLoading = discoverQuery.isPending && discoverQuery.fetchStatus === 'fetching'
  const isFetching = discoverQuery.isFetching
  const isError = discoverQuery.isError && !gated
  const isReady = discoverData !== undefined

  const tree = React.useMemo(() => discoverData?.tree ?? [], [discoverData])
  const folders = React.useMemo(() => discoverData?.folders ?? [], [discoverData])
  const whitelist = React.useMemo(() => discoverData?.whitelist ?? [], [discoverData])
  const lastRefresh = isReady ? dataUpdatedAt : null

  const [seededAt, setSeededAt] = React.useState<number | null>(null)
  if (discoverData && dataUpdatedAt !== seededAt) {
    setSeededAt(dataUpdatedAt)
    const toExpand = new Set<string>()
    for (const f of discoverData.folders) {
      if (f.parent && discoverData.whitelist.includes(f.imap_name)) toExpand.add(f.parent)
    }
    setExpanded(toExpand)
  }

  const draft = useFolderDraftStore((s) => s.draft)
  const setDraft = useFolderDraftStore((s) => s.setDraft)
  const [returnedWithDraft] = React.useState(draft !== null)
  const containerRef = React.useRef<HTMLDivElement>(null)

  // 已勾选文件夹的**有序**列表 —— 数组序 = SYNC_FOLDERS 数组序 = 侧边栏显示顺序。
  const order = React.useMemo(
    () =>
      draft === null
        ? whitelist
        : rebaseFolderDraft(draft, whitelist, new Set(folders.map((f) => f.imap_name))),
    [draft, whitelist, folders]
  )
  const selected = React.useMemo<ReadonlySet<string>>(() => new Set(order), [order])
  const dirty = isReady && !sameSeq(order, whitelist)

  const editOrder = React.useCallback(
    (next: readonly string[]): void =>
      setDraft(sameSeq(next, whitelist) ? null : { base: whitelist, order: next }),
    [setDraft, whitelist]
  )

  // 已保存的列表在别处变成了和草稿一样，草稿就没有内容了。
  React.useEffect(() => {
    if (isReady && draft !== null && !dirty) setDraft(null)
  }, [isReady, draft, dirty, setDraft])

  const toggleSelect = React.useCallback(
    (imapName: string): void => {
      if (selected.has(imapName)) {
        editOrder(order.filter((n) => n !== imapName))
        return
      }
      editOrder([...order, imapName])
    },
    [selected, order, editOrder]
  )

  // 保存后不再同步的文件夹，问一句要不要清理本地副本；又勾回来的不问。
  const cleanupPrompts = React.useMemo<ReadonlySet<string>>(
    () =>
      new Set(
        [...unsyncedOnSave].filter(
          (n) =>
            !whitelist.includes(n) &&
            !selected.has(n) &&
            !cleanupDismissed.has(n) &&
            !cleanupHidden.has(n)
        )
      ),
    [unsyncedOnSave, whitelist, selected, cleanupDismissed, cleanupHidden]
  )

  const toggleExpand = React.useCallback((imapName: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(imapName)) next.delete(imapName)
      else next.add(imapName)
      return next
    })
  }, [])

  const changedCount =
    order.filter((n) => !whitelist.includes(n)).length +
    whitelist.filter((n) => !selected.has(n)).length

  async function handleSave(): Promise<void> {
    setSaving(true)
    setSaveStatus('saving')
    try {
      // 清理接口会把文件夹移出同步名单：又勾回来的，先让撤销窗口里的清理落地再存名单，
      // 否则清理到期时会把它再移出去。
      const pendingCleanup = order.filter((n) => isDeferredHidden(FOLDER_CLEANUP_HIDE_SCOPE, n))
      if (pendingCleanup.length > 0) {
        await Promise.all(
          pendingCleanup.map((n) => commitDeferredFor(FOLDER_CLEANUP_HIDE_SCOPE, n))
        )
      }
      const res = await mailApi.folder.setWhitelist([...order])
      const removed = whitelist.filter((n) => !res.folders.includes(n))
      if (removed.length > 0) {
        setUnsyncedOnSave((names) => new Set([...names, ...removed]))
        setCleanupDismissed((names) => new Set([...names].filter((n) => !removed.includes(n))))
      }
      qc.setQueryData<FolderDiscoverResult>(
        qk.folder.discover(),
        (data) => data && { ...data, whitelist: res.folders }
      )
      // 保存途中又改过的话，把新改的部分留作草稿；草稿空了是改回了保存前的样子。
      const latest = useFolderDraftStore.getState().draft
      setDraft(latest === draft ? null : { base: res.folders, order: latest?.order ?? whitelist })
      // 保存条要消失了，焦点还在它上面才接过来；用户已经去了别处就不抢。
      const focused = document.activeElement
      if (focused === document.body || focused?.closest('[data-unsaved-bar]')) {
        containerRef.current?.focus({ preventScroll: true })
      }
      if (res.restart_required) markRestartRequired(['SYNC_FOLDERS'])
      if (customMailbox !== null) {
        const match = folders.find((f) => f.display_name === customMailbox)
        if (match && !res.folders.includes(match.imap_name)) {
          setView('inbox')
        }
      }
      setSaveStatus('saved')
      void qc.invalidateQueries({ queryKey: qk.folder.all() })
    } catch (e) {
      setSaveStatus('failed')
      toastFailure({ title: t('settings.folder.picker.saveFail'), error: e, t })
    } finally {
      setSaving(false)
    }
  }

  const dismissCleanup = React.useCallback((imapName: string): void => {
    setCleanupDismissed((names) => new Set(names).add(imapName))
  }, [])

  const handleCleanup = React.useCallback(
    (imapName: string, displayName: string): void => {
      deferCommit({
        title: t('settings.folder.picker.manage.cleanupOk', { name: displayName }),
        hide: { scope: FOLDER_CLEANUP_HIDE_SCOPE, ids: [imapName] },
        commit: async () => {
          const res = await mailApi.folder.cleanup(imapName)
          if (res.restart_required) markRestartRequired(['SYNC_FOLDERS'])
          dismissCleanup(imapName)
          void qc.invalidateQueries({ queryKey: qk.folder.all() })
        },
        onError: (e) =>
          toastFailure({ title: t('settings.folder.picker.manage.cleanupFail'), error: e, t })
      })
    },
    [mailApi, markRestartRequired, dismissCleanup, qc, t]
  )

  const displayNameByImap = React.useMemo(() => {
    const m = new Map<string, string>()
    for (const f of folders) m.set(f.imap_name, f.display_name)
    return m
  }, [folders])

  const folderManage = useFolderManage({
    setExpanded,
    customMailbox,
    setView,
    displayNameByImap
  })

  const cleanupHandlers: CleanupRowHandlers = {
    cleanupPrompts,
    onCleanup: handleCleanup,
    onDismissCleanup: dismissCleanup
  }

  const orderItems = React.useMemo<ReorderItem[]>(
    () => order.map((n) => ({ id: n, label: displayNameByImap.get(n) ?? n })),
    [order, displayNameByImap]
  )

  const handleReorder = React.useCallback(
    (list: ReorderItem[]): void => editOrder(list.map((item) => item.id)),
    [editOrder]
  )

  const globalNotify = envFlagOn(useEnvValue('FEISHU_NOTIFY_ENABLED'))
  const globalAi = envFlagOn(useEnvValue('LLM_AGENT_ENABLED'))

  if (envGated || gated) {
    return (
      <div className="flex items-start gap-3 rounded-lg border border-dashed border-ink-border px-4 py-5 bg-ink-2">
        <Server size={18} strokeWidth={1.75} className="shrink-0 mt-0.5 text-ink-fg-2" />
        <div>
          <div className="text-aux font-medium text-ink-fg">
            {t('settings.folder.picker.gatedTitle', { defaultValue: '需要 davmail 后端' })}
          </div>
          <div className="text-meta text-ink-fg-2 mt-1 leading-relaxed">
            {t('settings.folder.picker.gatedBody', {
              defaultValue:
                '多文件夹发现、勾选与同步仅在 davmail 后端可用。请在「账户」切换后端后再启用本区。'
            })}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="relative rounded-lg border border-ink-border-soft overflow-visible outline-none"
    >
      <div className="flex items-center gap-2.5 px-3 py-2 border-b border-ink-border-soft">
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={isFetching}
          className={cn(
            'inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-meta',
            'text-ink-fg-1 hover:bg-ink-3 hover:text-ink-fg transition-colors duration-fast',
            'disabled:opacity-50 disabled:pointer-events-none'
          )}
        >
          <RefreshCw size={13} strokeWidth={2} className={cn(isFetching && 'animate-spin')} />
          {t('settings.folder.picker.refresh', { defaultValue: '刷新' })}
        </button>
        <span className={cn('text-ink-fg-2 truncate', metaCls)}>
          {isReady
            ? t('settings.folder.picker.summary', {
                defaultValue: '共 {count} 个文件夹',
                count: folders.length
              })
            : isLoading
              ? t('settings.folder.picker.loadingMeta', { defaultValue: '拉取文件夹…' })
              : ''}
          {lastRefresh && isReady ? (
            <span className="text-ink-fg-3">
              {' · '}
              {t('settings.folder.picker.refreshedAt', {
                defaultValue: '上次刷新 {time}',
                time: new Date(lastRefresh).toLocaleTimeString()
              })}
            </span>
          ) : null}
        </span>
        <span className="ml-auto">
          <SavedIndicator status={saveStatus} />
        </span>
      </div>

      {isReady && tree.length === 0 ? (
        <div className="px-4 py-8 flex flex-col items-center gap-2 text-center">
          <span className="inline-flex items-center justify-center w-10 h-10 rounded-full bg-ink-3 text-ink-fg-3">
            <Folder size={18} strokeWidth={1.75} />
          </span>
          <div className="text-aux font-medium text-ink-fg">
            {t('settings.folder.picker.emptyTitle', {
              defaultValue: '没有可同步的自定义文件夹'
            })}
          </div>
          <div className="text-meta text-ink-fg-2 max-w-sm leading-relaxed">
            {t('settings.folder.picker.emptyBody', {
              defaultValue:
                '你的邮箱里暂未发现收件箱 / 发件箱以外的文件夹。在 Outlook 里新建文件夹后点「刷新」重新拉取。'
            })}
          </div>
        </div>
      ) : isReady ? (
        <>
          <div className="max-h-80 overflow-y-auto scrollbar-thin divide-y divide-ink-border-soft/60">
            {tree.map((node) => (
              <FolderRow
                key={node.imap_name}
                node={node}
                depth={0}
                selected={selected}
                expanded={expanded}
                onToggleSelect={toggleSelect}
                onToggleExpand={toggleExpand}
                manage={folderManage.manage}
                cleanup={cleanupHandlers}
              />
            ))}
          </div>

          <FolderSyncedOrderSection
            orderItems={orderItems}
            onReorder={handleReorder}
            globalNotify={globalNotify}
            globalAi={globalAi}
            prefOf={folderManage.prefOf}
            prefBusy={folderManage.prefBusy}
            savePref={folderManage.savePref}
            iconAnchor={folderManage.iconAnchor}
            openIconPicker={folderManage.openIconPicker}
            closeIconPicker={folderManage.closeIconPicker}
          />

          {dirty ? (
            <UnsavedBar
              count={Math.max(changedCount, 1)}
              hint={
                changedCount > 0
                  ? t('settings.folder.picker.dirtyHint', {
                      defaultValue: '保存并重启后台服务后生效'
                    })
                  : t('settings.folder.picker.orderOnlyHint', {
                      defaultValue: '仅调整显示顺序，保存后立即生效'
                    })
              }
              highlight={returnedWithDraft}
              onSave={handleSave}
              onDiscard={() => {
                setDraft(null)
                containerRef.current?.focus({ preventScroll: true })
              }}
              busy={saving}
            />
          ) : null}
        </>
      ) : isError ? (
        <QueryErrorState
          title={t('settings.folder.picker.errorTitle')}
          error={discoverQuery.error}
          retryLabel={t('common.reload')}
          retrying={isFetching}
          onRetry={() => void refresh()}
        />
      ) : (
        <div className="px-4 py-8 flex items-center justify-center gap-2 text-meta text-ink-fg-2">
          <Loader2 size={14} className="animate-spin" />
          {t('settings.folder.picker.loading', { defaultValue: '加载中…' })}
        </div>
      )}

      <FolderDeleteConfirmDialog
        open={folderManage.deleteOpen}
        target={folderManage.renderDeleteTarget}
        deleting={folderManage.deleting}
        onCancel={folderManage.closeDelete}
        onConfirm={folderManage.confirmDelete}
      />
    </div>
  )
}
