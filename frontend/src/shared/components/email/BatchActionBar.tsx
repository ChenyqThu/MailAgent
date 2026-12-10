// Sprint 12 — floating batch action bar per mockup-inbox.html lines 2547-2596.
// Portaled to document.body so it can use position:fixed without inheriting
// the inbox layout's stacking context (the nav + status bar sit on z-40, so
// the bar's z-40 keeps it above content + below modal overlays).
//
// Visibility is gated entirely on `batch.mode === 'on'` — the bar stays
// mounted (with .hidden class for the fade-out CSS) once the user has
// entered batch mode, even if selection drops to 0. Esc exits.

import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Flag, Mail, RefreshCw, X } from 'lucide-react'

import type { JobEnqueueResult } from '@shared/api/types'
import { cn } from '@shared/lib/cn'
import { describeError } from '@shared/lib/describeError'
import {
  MARK_DONE_OPTS,
  useEmailFlagMutation,
  type EmailFlagWrite
} from '@shared/hooks/useEmailFlagMutation'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { isInsideOverlay } from '@shared/hooks/useShortcut'
import { useBatch } from '@shared/state/batch'
import { useMailApi } from '@shared/hooks/useMailApi'
import { watchResyncJob } from '@shared/state/resyncJob'
import { toastError } from '@shared/state/toast'

// 不含 [role="dialog"]：停靠在右侧的助手对话也是这个角色，常开着，算进来 Esc 就永远退不出去。
const OPEN_OVERLAY = '[role="menu"], [role="listbox"], [aria-modal="true"], [data-nav-peek]'

const ACTION_BTN =
  'flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-aux text-ink-fg-1 hover:text-ink-fg hover:bg-ink-3 active:bg-ink-4 active:scale-[0.97] transition-[color,background-color,transform] duration-fast'

interface Props {
  /** 列表里此刻显示着的邮件 —— 「选择已加载的 N 封」的范围，选择也只保留在这个范围里。 */
  visibleIds: ReadonlyArray<number>
  /** 邮箱 + 筛选条件的组合，变了就清空选择。 */
  filterKey: string
  /** 选中邮件是否全部已加旗标 — 决定旗标按钮 toggle 方向 (全 flagged→取消, 否则→加旗标)。 */
  selectedAllFlagged: boolean
}

export function BatchActionBar({
  visibleIds,
  filterKey,
  selectedAllFlagged
}: Props): React.ReactElement | null {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const queryClient = useQueryClient()

  const mode = useBatch((s) => s.mode)
  const exit = useBatch((s) => s.exit)
  const clear = useBatch((s) => s.clear)
  const selectAll = useBatch((s) => s.selectAll)
  const selectedIds = useBatch((s) => s.selectedIds)
  const retainOnly = useBatch((s) => s.retainOnly)
  const { write, isPending } = useEmailFlagMutation()
  const [enqueuing, setEnqueuing] = useState(false)
  const busy = isPending || enqueuing

  const filterKeyRef = useRef(filterKey)
  useEffect(() => {
    if (filterKeyRef.current === filterKey) return
    filterKeyRef.current = filterKey
    clear()
  }, [filterKey, clear])
  useEffect(() => {
    retainOnly(visibleIds)
  }, [visibleIds, selectedIds, retainOnly])

  // 进出场：底部浮动条，进 y:16→0 + autoAlpha(DUR.base)，退反向(DUR.fast)。
  // 退场延迟卸载，index.css 已移除会瞬间隐藏的 display:none!important。
  const { shouldRender, scopeRef } = useExitAnimation<HTMLDivElement>(mode !== 'off', {
    backdrop: false,
    from: { autoAlpha: 0, y: 16 }
  })

  // Esc exits batch mode entirely (mockup contract)，但先让给开着的菜单和对话框：它们自己
  // 监听 Esc，焦点也不一定在里面。
  const onEscape = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (isInsideOverlay(evt.target) || document.querySelector(OPEN_OVERLAY) !== null) return false
      evt.preventDefault()
      exit()
      return true
    },
    [exit]
  )
  useKeymapShortcut('batchExit', onEscape, { enabled: mode === 'on' })

  if (!shouldRender || typeof document === 'undefined') return null

  const selected = selectedIds.length
  const empty = selected === 0
  const total = visibleIds.length
  const flagLabel = t(selectedAllFlagged ? 'batchbar.unflag' : 'batchbar.flag')

  // 一次批量写入，列表当场就变；失败整批回滚，`not_found` 的逐封回滚，成功提示带「撤销」。
  function runBulk(label: string, opts: EmailFlagWrite['opts']): void {
    if (empty) return
    const ids = [...selectedIds]
    const startedIn = filterKey
    write({
      ids,
      opts,
      undo: { title: (n) => t('batchToast.ok', { op: label, n }) },
      onFailed: () => {
        // 还在原来的视图里、也没有另选别的，就把选择还回去，方便再试一次。
        const batch = useBatch.getState()
        if (batch.mode === 'off' || batch.selectedIds.length > 0) return
        if (filterKeyRef.current === startedIn) batch.selectAll(ids)
      }
    })
    clear()
  }

  // D2b — 批量重传 Notion: 起一个 async_jobs resync job (后台串行), watchResyncJob
  // 接管进度 toast + 终态 (不阻塞 / 不依赖本组件存活)。enqueue 本身失败才在此报错。
  async function runResyncBatch(): Promise<void> {
    if (empty) return
    const ids = [...selectedIds]
    setEnqueuing(true)
    try {
      const res = (await mailApi.email.batchResync(ids)) as JobEnqueueResult
      clear()
      watchResyncJob({ mailApi, queryClient, t, jobId: res.job_id, total: ids.length })
    } catch (err) {
      toastError(t('toolbarToast.resyncFailGeneric'), describeError(err, t).message)
    } finally {
      setEnqueuing(false)
    }
  }

  return createPortal(
    <div
      ref={scopeRef}
      id="batch-bar"
      className={cn('floating flex items-center gap-2 whitespace-nowrap', empty && 'batch-empty')}
      role="toolbar"
      aria-label={t('batchbar.aria')}
    >
      <div className="flex items-center gap-2">
        {/* 主题 v2 — text-coral 上移到带 wash 的父级: 亮色 accent 变浅后,
            index.css 的 [bg-coral/*][text-coral] 亮色护栏按元素匹配, 计数字色
            随父级继承才能吃到 -hi 加深 (a11y AA)。 */}
        <span className="w-7 h-7 rounded-md bg-coral/15 border border-coral/30 text-coral grid place-items-center">
          <span className="text-meta font-mono font-semibold tabular-nums">{selected}</span>
        </span>
        <span className="text-aux text-ink-fg">{t('batchbar.selection', { n: selected })}</span>
        <button
          type="button"
          className="text-aux text-ink-fg-2 hover:text-ink-fg transition-colors duration-fast px-1"
          onClick={() => selectAll(visibleIds)}
        >
          {t('batchbar.selectAll', { n: total })}
        </button>
        <button
          type="button"
          className="text-aux text-ink-fg-2 hover:text-ink-fg transition-colors duration-fast px-1"
          onClick={() => clear()}
        >
          {t('batchbar.clear')}
        </button>
      </div>

      <div className="w-px h-5 bg-ink-border mx-1" />

      <button
        type="button"
        className={ACTION_BTN}
        disabled={busy}
        aria-busy={busy}
        onClick={() => runBulk(t('batchbar.markRead'), { isRead: true })}
      >
        <Mail size={13} strokeWidth={2} />
        <span>{t('batchbar.markRead')}</span>
      </button>
      <button
        type="button"
        className={ACTION_BTN}
        disabled={busy}
        aria-busy={busy}
        onClick={() => runBulk(flagLabel, { isFlagged: !selectedAllFlagged })}
      >
        <Flag size={13} strokeWidth={2} />
        <span>{flagLabel}</span>
      </button>
      <button
        type="button"
        className={ACTION_BTN}
        disabled={busy}
        aria-busy={busy}
        onClick={() => runBulk(t('batchbar.markDone'), MARK_DONE_OPTS)}
      >
        <CheckCircle2 size={13} strokeWidth={2} />
        <span>{t('batchbar.markDone')}</span>
      </button>
      <button
        type="button"
        className={ACTION_BTN}
        disabled={busy}
        aria-busy={busy}
        onClick={() => void runResyncBatch()}
      >
        <RefreshCw size={13} strokeWidth={2} />
        <span>{t('batchbar.resync')}</span>
      </button>

      <div className="w-px h-5 bg-ink-border mx-1 ml-auto" />

      <kbd>Esc</kbd>
      <button
        type="button"
        className="text-ink-fg-2 hover:text-ink-fg p-1.5 rounded hover:bg-ink-3 active:bg-ink-4 active:scale-[0.96] transition-[color,background-color,transform] duration-fast grid place-items-center"
        title={t('batchbar.exitTooltip')}
        aria-label={t('batchbar.exitTooltip')}
        onClick={() => exit()}
      >
        <X size={14} strokeWidth={2} />
      </button>
    </div>,
    document.body
  )
}
