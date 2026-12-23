// 历史版本：和正文并排的右侧栏，放不下时浮在正文上。版本列表 + 单条快照查看 + 回滚（直接执行、
// 可撤销 / 409 态）。
//
// 三条服务端语义，UI 措辞与分支全靠它们，别按直觉改：
//   · 列表是**新 → 旧**，且**不带快照正文**（只有 `snapshot_bytes`）—— 展开某一行才去
//     `GET /library/file/{id}/history/{history_id}` 单独取那一条。
//   · 快照存的是**那次写入之后**的正文，不是之前 ⇒ 「回滚到这一版」= 把这份正文原样写回，
//     文案不能写成「恢复到这次修改之前」。
//   · 回滚**走的是一次普通写**（同一道 `expected_hash` CAS）⇒ 它**也会撞 409**：打开历史之后
//     文件在应用之外被改了。撞了不是失败到此为止 —— 服务端下一次会用新 hash 重算，所以给
//     「重试」而不是只弹一句 toast。
//
// `changed_by` 三档（`'user'` / agent id / `'external'`）各有措辞（`parts.tsx::ActorName`）；`external` 那档**天生没有**
// change_note（它是打开时对账补记的外部改动，用户只在这里会知道有过这次对账），占位文案必须把这件事说出来。

import { useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@shared/lib/cn'

import type { LibraryFile, LibraryHistoryEntry } from '@shared/api/types/library'
import { isLibraryVersionConflict } from '@shared/api/library'
import { X } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { formatFileSize } from '@shared/format'
import { HISTORY_MAX_PER_FILE, HISTORY_MAX_TOTAL_BYTES } from '@shared/libraryConstants'
import { offerUndo } from '@shared/lib/deferredCommit'
import { toastError, toastSuccess } from '@shared/state/toast'
import { useToastInset } from '@shared/state/toast-inset'

import { toastLibraryFailure } from './failure'
import { formatShortTime, libraryErrorText, momentLabel } from './fileMeta'
import {
  useInvalidateLibrary,
  useLibraryApi,
  useLibraryHistoryQuery,
  useLibraryHistorySnapshotQuery,
  useRefetchDetail
} from './hooks'
import { ActorName, Notice } from './parts'

/** 回滚之后文件又被改过：这时撤销会盖掉那次改动。 */
class ChangedSinceRollbackError extends Error {}

interface Props {
  open: boolean
  onOpenChange(open: boolean): void
  file: LibraryFile
}

/** 展开的快照正文。单独一个组件 = query 只在真的展开时挂载（列表 50 行不预取 50 份正文）。 */
function SnapshotBody({ fileId, historyId }: { fileId: number; historyId: number }): ReactElement {
  const { t } = useTranslation()
  const snapshot = useLibraryHistorySnapshotQuery(fileId, historyId)
  if (snapshot.isPending) return <Skeleton rows={3} className="mt-2" width="2/3" />
  if (snapshot.isError) {
    return (
      <Notice tone="fail" className="mt-2">
        {t('library.history.snapshotFailed')}
        <span className="ml-1.5 text-ink-fg-2">{libraryErrorText(snapshot.error, t)}</span>
      </Notice>
    )
  }
  const text = snapshot.data.content_snapshot
  return (
    <pre
      data-testid="library-history-snapshot"
      className={cn(
        'mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-[var(--r-ctl)] bg-ink-fg/[0.04] px-3 py-2 text-aux leading-5 text-ink-fg-1 scrollbar-thin',
        text === '' ? 'font-sans' : 'font-mono'
      )}
    >
      {text === '' ? t('library.history.snapshotEmpty') : text}
    </pre>
  )
}

const PANEL_WIDTH = 320
/** 正文至少留这么宽；放不下时侧栏浮在正文上。 */
const MIN_BODY_WIDTH = 560

/** 侧栏占位还是浮起，以及它的左缘离窗口右缘多远（右上角的提示给它让位）。右边可能还开着 AI 侧栏，
 *  所以量的是这一块的宽度，不是窗口宽度。 */
function usePanelPlacement(
  panelRef: RefObject<HTMLElement | null>,
  open: boolean
): { floating: boolean; inset: number } {
  const [placement, setPlacement] = useState({ floating: false, inset: PANEL_WIDTH })
  useLayoutEffect(() => {
    const row = panelRef.current?.parentElement
    if (!open || !row) return
    const measure = (): void => {
      const { width, right } = row.getBoundingClientRect()
      const floating = width > 0 && width < PANEL_WIDTH + MIN_BODY_WIDTH
      const inset = Math.max(0, window.innerWidth - right) + PANEL_WIDTH
      setPlacement((cur) =>
        cur.floating === floating && cur.inset === inset ? cur : { floating, inset }
      )
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    return () => observer.disconnect()
  }, [panelRef, open])
  return placement
}

export function HistoryPanel({ open, onOpenChange, file }: Props): ReactElement | null {
  const { t } = useTranslation()
  const api = useLibraryApi()
  const invalidate = useInvalidateLibrary()
  const refetchDetail = useRefetchDetail()
  const history = useLibraryHistoryQuery(file.id, open)
  const [snapshotId, setSnapshotId] = useState<number | null>(null)
  /** 撞了 409 的那一条 —— 只有它显示冲突条与「重试」。 */
  const [conflictId, setConflictId] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const panelRef = useRef<HTMLElement>(null)
  const { floating, inset } = usePanelPlacement(panelRef, open)
  useToastInset(open ? inset : null)

  const entries: readonly LibraryHistoryEntry[] = history.data ?? []

  const runRollback = async (entry: LibraryHistoryEntry): Promise<void> => {
    if (file.id === null) return
    const id = file.id
    // 回滚前的正文 = 历史里最新那条，前提是它确实就是磁盘上的当前版本。
    const head = entries[0]
    const undoTo = head !== undefined && head.new_hash === file.content_hash ? head.id : null
    setBusy(true)
    try {
      const rolledBack = await api.rollback(id, entry.id)
      setConflictId(null)
      const title = t('library.history.rollbackDoneToast', {
        time: formatShortTime(entry.created_at)
      })
      if (undoTo === null) toastSuccess(title)
      else offerRollbackUndo(id, undoTo, rolledBack.content_hash, title)
      // 刷新完才放开按钮：在那之前列表与当前版本对不上，接着回滚会记错撤销的落点。
      await invalidate.changed({ folders: [file.parent_path], fileId: id })
    } catch (err) {
      if (isLibraryVersionConflict(err)) {
        // 文件在应用之外被改过 ⇒ 服务端拿到的当前 hash 与它自己读到的对不上。重拉一遍
        // （预览面 / 历史列表都要跟着变），再让用户决定要不要用新版本再回滚一次。
        setConflictId(entry.id)
        await invalidate.changed({ folders: [file.parent_path], fileId: id })
      } else {
        toastLibraryFailure(t('library.history.rollbackFailed'), err, t)
      }
    } finally {
      setBusy(false)
    }
  }

  /** 撤销 = 再滚回去。rollback 接口不收客户端的 hash，中途别人改过它也照写，所以先自己比一遍。 */
  const offerRollbackUndo = (
    id: number,
    historyId: number,
    expectedHash: string | null,
    title: string
  ): void => {
    offerUndo({
      title,
      undo: async () => {
        const current = await refetchDetail({ id })
        if (current.content_hash !== expectedHash) throw new ChangedSinceRollbackError()
        await api.rollback(id, historyId)
      },
      onUndone: () => void invalidate.changed({ folders: [file.parent_path], fileId: id }),
      onUndoError: (err) => {
        if (err instanceof ChangedSinceRollbackError || isLibraryVersionConflict(err)) {
          toastError(t('library.history.undoConflict'))
        } else toastLibraryFailure(t('undo.failed'), err, t)
      }
    })
  }

  if (!open) return null
  return (
    <aside
      ref={panelRef}
      aria-label={t('library.history.title')}
      data-testid="library-history-panel"
      data-floating={floating || undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        // 焦点在侧栏里时 Esc 收起它，不论正文是不是正在编辑。
        event.preventDefault()
        onOpenChange(false)
      }}
      className={cn(
        'flex max-w-full shrink-0 flex-col overflow-hidden border-l border-[var(--hairline)]',
        floating && 'absolute inset-y-0 right-0 z-30 bg-ink-1 [box-shadow:var(--pop-shadow)]'
      )}
      style={{ width: PANEL_WIDTH }}
    >
      <div className="flex h-11 shrink-0 items-center gap-2 pl-4 pr-3">
        <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-fg">
          {t('library.history.title')}
        </h2>
        <HoverTip asChild side="bottom" text={t('common.close')}>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t('common.close')}
            onClick={() => onOpenChange(false)}
            className="w-8 px-0"
          >
            <X className="size-4" />
          </Button>
        </HoverTip>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 text-aux text-ink-fg-2 scrollbar-thin">
        <p className="pb-2 leading-5">
          {/* 条数与总量取自 `libraryConstants`（与 Python 侧有 parity 闸），不在文案里手抄数字。 */}
          {t('library.history.retention', {
            n: HISTORY_MAX_PER_FILE,
            size: formatFileSize(HISTORY_MAX_TOTAL_BYTES)
          })}
        </p>
        {history.isPending ? (
          <Skeleton rows={5} className="py-2" width="2/3" />
        ) : history.isError ? (
          <Notice
            tone="fail"
            actions={
              <Button size="sm" variant="ghost" onClick={() => void history.refetch()}>
                {t('common.reload')}
              </Button>
            }
          >
            {t('library.history.loadFailed')}
            <span className="ml-1.5 text-ink-fg-2">{libraryErrorText(history.error, t)}</span>
          </Notice>
        ) : entries.length === 0 ? (
          <p className="py-2">{t('library.history.empty')}</p>
        ) : (
          entries.map((entry, index) => {
            // 列表是新 → 旧，所以「上一版」在**后**一个下标；最老那条没有对照，不显示增减。
            const older = entries[index + 1]
            const delta = older ? entry.snapshot_bytes - older.snapshot_bytes : null
            // 与磁盘当前正文同 hash = 这就是当前版本，回滚到它是空操作（服务端 no-op）。
            const isCurrent = file.content_hash !== null && entry.new_hash === file.content_hash
            return (
              <div
                key={entry.id}
                data-testid="library-history-row"
                data-history-id={entry.id}
                className="border-b border-[var(--hairline)] py-2.5 leading-5 last:border-b-0"
              >
                <div className="flex items-baseline gap-3">
                  <span className="min-w-0 flex-1 text-ink-fg">
                    <span className="tabular-nums" title={formatShortTime(entry.created_at)}>
                      {momentLabel(entry.created_at, t)}
                    </span>
                    <span className="ml-3">
                      <ActorName who={entry.changed_by} />
                    </span>
                  </span>
                  {isCurrent ? (
                    <span className="shrink-0" title={t('library.history.currentVersionHint')}>
                      {t('library.history.currentVersion')}
                    </span>
                  ) : null}
                </div>
                <div>
                  {entry.change_note ??
                    (entry.changed_by === 'external'
                      ? t('library.history.externalNoNote')
                      : t('library.history.noNote'))}
                </div>
                <div className="tabular-nums">
                  {formatFileSize(entry.snapshot_bytes)}
                  {delta !== null && delta !== 0 ? (
                    <span className="ml-1.5">
                      {delta > 0 ? '+' : '−'}
                      {formatFileSize(Math.abs(delta))}
                    </span>
                  ) : null}
                </div>
                <div className="-ml-2.5 mt-0.5 flex items-center">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="font-normal text-ink-fg-1"
                    aria-expanded={snapshotId === entry.id}
                    data-testid="library-history-view"
                    onClick={() => setSnapshotId(snapshotId === entry.id ? null : entry.id)}
                  >
                    {t('library.actions.viewSnapshot')}
                  </Button>
                  {isCurrent ? null : (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="font-normal text-ink-fg-1"
                      disabled={busy}
                      data-testid="library-history-rollback"
                      onClick={() => {
                        setConflictId(null)
                        void runRollback(entry)
                      }}
                    >
                      {t('library.actions.rollback')}
                    </Button>
                  )}
                </div>
                {snapshotId === entry.id && file.id !== null ? (
                  <SnapshotBody fileId={file.id} historyId={entry.id} />
                ) : null}
              </div>
            )
          })
        )}
      </div>

      {conflictId !== null ? (
        <div data-testid="library-history-conflict" className="shrink-0 px-4 pb-4">
          <Notice
            tone="warn"
            actions={
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  data-testid="library-history-retry"
                  onClick={() => {
                    const entry = entries.find((e) => e.id === conflictId)
                    if (entry) void runRollback(entry)
                  }}
                >
                  {t('common.retry')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setConflictId(null)}
                >
                  {t('common.cancel')}
                </Button>
              </>
            }
          >
            <span className="font-medium">{t('library.history.conflictTitle')}</span>
            <span className="ml-1.5">{t('library.history.conflictBody')}</span>
          </Notice>
        </div>
      ) : null}
    </aside>
  )
}
