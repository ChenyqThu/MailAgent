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
import {
  Archive,
  CheckCircle2,
  Flag,
  FolderInput,
  LogOut,
  Mail,
  MailOpen,
  Pin,
  PinOff,
  X
} from 'lucide-react'

import type { JobEnqueueResult } from '@shared/api/types'
import { cn } from '@shared/lib/cn'
import { offerUndo } from '@shared/lib/deferredCommit'
import { toastFailure } from '@shared/lib/toastFailure'
import { useArchiveEmail } from '@shared/hooks/useArchiveEmail'
import {
  MARK_DONE_OPTS,
  useEmailFlagMutation,
  type EmailFlagWrite
} from '@shared/hooks/useEmailFlagMutation'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useMailBackendKind } from '@shared/hooks/useMailBackendKind'
import { useSetPinnedBatch } from '@shared/hooks/usePinnedSync'
import { isInsideOverlay } from '@shared/hooks/useShortcut'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Kbd } from '@shared/components/ui/Kbd'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { useActiveEmail } from '@shared/state/active-email'
import { useBatch } from '@shared/state/batch'
import { isComposerActive } from '@shared/state/compose'
import { usePinned } from '@shared/state/pinned'
import { useMailApi } from '@shared/hooks/useMailApi'
import { watchResyncJob } from '@shared/state/resyncJob'

import { MoveToMenu } from './MoveToMenu'
import { useMoveToFolder } from './useMoveToFolder'
import { ResyncConfirmDialog } from './ResyncConfirmDialog'

// 不含 [role="dialog"]：停靠在右侧的助手对话也是这个角色，常开着，算进来 Esc 就永远退不出去。
const OPEN_OVERLAY = '[role="menu"], [role="listbox"], [aria-modal="true"], [data-nav-peek]'

const ACTION_BTN =
  'flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-aux text-ink-fg-1 hover:text-ink-fg hover:bg-ink-3 active:bg-ink-4 active:scale-[0.97] transition-[color,background-color,transform] duration-fast'

interface Props {
  /** 列表里此刻显示着的邮件 —— 「选择已加载的 N 封」的范围。 */
  visibleIds: ReadonlyArray<number>
  /** 列表里的全部邮件，含折叠的线程和日期组里的成员。选择只保留在这个范围里：折叠只影响显示，
   *  邮件真正离开列表才从选择里去掉。 */
  listedIds: ReadonlyArray<number>
  /** 邮箱 + 筛选条件的组合，变了就清空选择。 */
  filterKey: string
  /** 选中邮件是否全部已加旗标 — 决定旗标按钮 toggle 方向 (全 flagged→取消, 否则→加旗标)。 */
  selectedAllFlagged: boolean
  /** 选中邮件是否全部已读 —— 是的话「标为已读」换成「标为未读」。 */
  selectedAllRead: boolean
}

/** 批量栏上的一个动作按钮，名称旁显示键位（`kbd` 传 `<Kbd shortcut=… />`）。 */
function ActionButton({
  icon,
  label,
  kbd,
  busy,
  onClick
}: {
  icon: React.ReactNode
  label: string
  kbd: React.ReactNode
  busy: boolean
  onClick: () => void
}): React.ReactElement {
  return (
    <button type="button" className={ACTION_BTN} disabled={busy} aria-busy={busy} onClick={onClick}>
      {icon}
      <span>{label}</span>
      <span aria-hidden>{kbd}</span>
    </button>
  )
}

export function BatchActionBar({
  visibleIds,
  listedIds,
  filterKey,
  selectedAllFlagged,
  selectedAllRead
}: Props): React.ReactElement | null {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const queryClient = useQueryClient()
  // 归档和移动只有能移动邮件的邮件源才有（与详情工具栏同一判断）。
  const canMove = useMailBackendKind() !== 'applescript'
  const archive = useArchiveEmail()
  const moveToFolder = useMoveToFolder()
  const setPinnedBatch = useSetPinnedBatch()
  const [resyncConfirm, setResyncConfirm] = useState(false)
  const [moveOpen, setMoveOpen] = useState(false)
  const moreRef = useRef<HTMLButtonElement>(null)
  const moveTriggerRef = useRef<HTMLButtonElement>(null)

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
    retainOnly(listedIds)
  }, [listedIds, selectedIds, retainOnly])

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

  const selected = selectedIds.length
  const empty = selected === 0
  const total = visibleIds.length
  const flagLabel = t(selectedAllFlagged ? 'batchbar.unflag' : 'batchbar.flag')
  const readLabel = t(selectedAllRead ? 'batchbar.markUnread' : 'batchbar.markRead')

  /** 选择还回去，方便再试一次 —— 前提是还在原来的视图里、也没有另选别的。 */
  const restoreSelection = (ids: ReadonlyArray<number>, startedIn: string): void => {
    const batch = useBatch.getState()
    if (batch.mode === 'off' || batch.selectedIds.length > 0) return
    if (filterKeyRef.current === startedIn) batch.selectAll(ids)
  }

  // 一次批量写入，列表当场就变；失败整批回滚，`not_found` 的逐封回滚，成功提示带「撤销」。
  function runBulk(label: string, opts: EmailFlagWrite['opts']): void {
    if (empty) return
    const ids = [...selectedIds]
    const startedIn = filterKey
    write({
      ids,
      opts,
      undo: { title: (n) => t('batchToast.ok', { op: label, n }) },
      onFailed: () => restoreSelection(ids, startedIn)
    })
    clear()
  }

  // 勾选里折叠线程的母行代表整条线程（与单封「标记完成」一致）：其余成员一并摘旗，撤销一起还原。
  function runMarkDone(): void {
    if (empty) return
    const ids = [...selectedIds]
    const threads = useActiveEmail.getState().collapsedThreads
    const parents = ids.filter((id) => (threads.get(id)?.length ?? 0) > 1)
    const startedIn = filterKey
    write({
      ids,
      opts: MARK_DONE_OPTS,
      ...(parents.length > 0 && {
        cascadeFrom: parents,
        cascadeIds: [
          ...new Set(
            parents.flatMap((id) => threads.get(id) ?? []).filter((id) => !ids.includes(id))
          )
        ]
      }),
      undo: { title: (n) => t('batchToast.ok', { op: t('batchbar.markDone'), n }) },
      onFailed: () => restoreSelection(ids, startedIn)
    })
    clear()
  }

  // 归档和移动同样立即生效：选中的邮件先从列表里拿掉，没移走的放回来，选择也还回去。
  function runMove(start: (ids: number[], onFailed: (failed: number[]) => void) => void): void {
    if (empty) return
    const ids = [...selectedIds]
    const startedIn = filterKey
    // 折叠线程的其余成员会跟着母行一起移，没移走时只把勾选过的行还回去。
    start(ids, (failed) =>
      restoreSelection(
        failed.filter((id) => ids.includes(id)),
        startedIn
      )
    )
    clear()
  }
  const runArchive = (): void => runMove((ids, onFailed) => void archive(ids, { onFailed }))
  const runMoveTo = (imapName: string, label: string): void =>
    runMove((ids, onFailed) => void moveToFolder(ids, imapName, label, { onFailed }))

  // 置顶：勾选的全都置顶了就全部取消，否则把没置顶的置顶。整批全有或全无，只给一条提示。
  const pinnedIds = usePinned((s) => s.pinned)
  const selectedAllPinned = !empty && selectedIds.every((id) => pinnedIds.includes(id))
  const runTogglePin = (): void => {
    if (empty) return
    const target = !selectedAllPinned
    const selection = [...selectedIds]
    const ids = selection.filter((id) => usePinned.getState().pinned.includes(id) !== target)
    const startedIn = filterKey
    clear()
    void setPinnedBatch(ids, target).then((result) => {
      if (!result.ok) {
        toastFailure({
          title: t(target ? 'batchToast.pinFailed' : 'batchToast.unpinFailed', { n: ids.length }),
          error: result.error,
          t
        })
        restoreSelection(selection, startedIn)
        return
      }
      offerUndo({
        title: t(target ? 'batchToast.pinned' : 'batchToast.unpinned', { n: ids.length }),
        undo: async () => {
          const back = await setPinnedBatch(ids, !target)
          if (!back.ok) throw back.error
        }
      })
    })
  }
  const pinLabel = t(selectedAllPinned ? 'batchbar.unpin' : 'batchbar.pin')

  // 勾选了邮件时，S / U / E / ⇧E 作用于勾选的邮件，与这里的按钮相同。
  const latest = useRef({ runBulk, runMarkDone, runArchive, runTogglePin, readLabel, flagLabel })
  useEffect(() => {
    latest.current = { runBulk, runMarkDone, runArchive, runTogglePin, readLabel, flagLabel }
  })
  const keysOn = mode === 'on' && !empty && !busy
  const onBatchKey = useCallback((evt: KeyboardEvent, act: () => void): boolean => {
    if (evt.repeat || isComposerActive() || isInsideOverlay(evt.target)) return false
    evt.preventDefault()
    act()
    return true
  }, [])
  useKeymapShortcut(
    'batchToggleRead',
    useCallback(
      (evt: KeyboardEvent) =>
        onBatchKey(evt, () =>
          latest.current.runBulk(latest.current.readLabel, { isRead: !selectedAllRead })
        ),
      [onBatchKey, selectedAllRead]
    ),
    { enabled: keysOn }
  )
  useKeymapShortcut(
    'batchToggleFlag',
    useCallback(
      (evt: KeyboardEvent) =>
        onBatchKey(evt, () =>
          latest.current.runBulk(latest.current.flagLabel, { isFlagged: !selectedAllFlagged })
        ),
      [onBatchKey, selectedAllFlagged]
    ),
    { enabled: keysOn }
  )
  useKeymapShortcut(
    'batchMarkDone',
    useCallback(
      (evt: KeyboardEvent) => onBatchKey(evt, () => latest.current.runMarkDone()),
      [onBatchKey]
    ),
    { enabled: keysOn }
  )
  useKeymapShortcut(
    'batchArchive',
    useCallback(
      (evt: KeyboardEvent) => onBatchKey(evt, () => latest.current.runArchive()),
      [onBatchKey]
    ),
    { enabled: keysOn && canMove }
  )
  useKeymapShortcut(
    'batchTogglePin',
    useCallback(
      (evt: KeyboardEvent) => onBatchKey(evt, () => latest.current.runTogglePin()),
      [onBatchKey]
    ),
    { enabled: keysOn }
  )

  // ⌘K：批量模式里列出对勾选邮件能做的事，命令名带上封数。
  useRegisterPaletteCommands(
    'mail-batch',
    [
      {
        id: 'toggleRead',
        label: t(
          selectedAllRead ? 'emailPalette.batch.markUnread' : 'emailPalette.batch.markRead',
          {
            n: selected
          }
        ),
        keywords: ['mark read unread', '已读 未读'],
        icon: selectedAllRead ? Mail : MailOpen,
        shortcut: 'batchToggleRead',
        enabled: !empty && !busy,
        run: () => runBulk(readLabel, { isRead: !selectedAllRead })
      },
      {
        id: 'toggleFlag',
        label: t(selectedAllFlagged ? 'emailPalette.batch.unflag' : 'emailPalette.batch.flag', {
          n: selected
        }),
        keywords: ['flag', '标旗 旗标'],
        icon: Flag,
        shortcut: 'batchToggleFlag',
        enabled: !empty && !busy,
        run: () => runBulk(flagLabel, { isFlagged: !selectedAllFlagged })
      },
      {
        id: 'markDone',
        label: t('emailPalette.batch.markDone', { n: selected }),
        keywords: ['mark done complete', '标记完成 办完'],
        icon: CheckCircle2,
        shortcut: 'batchMarkDone',
        enabled: !empty && !busy,
        run: runMarkDone
      },
      {
        id: 'togglePin',
        label: t(selectedAllPinned ? 'emailPalette.batch.unpin' : 'emailPalette.batch.pin', {
          n: selected
        }),
        keywords: ['pin unpin', '置顶 取消置顶'],
        icon: selectedAllPinned ? PinOff : Pin,
        shortcut: 'batchTogglePin',
        enabled: !empty && !busy,
        run: runTogglePin
      },
      {
        id: 'archive',
        label: t('emailPalette.batch.archive', { n: selected }),
        keywords: ['archive', '归档'],
        icon: Archive,
        shortcut: 'batchArchive',
        enabled: canMove && !empty && !busy,
        run: runArchive
      },
      {
        id: 'moveTo',
        label: t('emailPalette.batch.moveTo', { n: selected }),
        keywords: ['move to folder', '移到 移动 文件夹'],
        icon: FolderInput,
        enabled: canMove && !empty && !busy,
        run: () => setMoveOpen(true)
      },
      {
        id: 'exitBatch',
        label: t('list.batch.exit'),
        keywords: ['exit batch', '退出批量'],
        icon: LogOut,
        shortcut: 'batchExit',
        run: exit
      }
    ],
    {
      title: t('emailPalette.batch.title', { n: selected }),
      level: 'object',
      enabled: mode === 'on'
    }
  )

  if (!shouldRender || typeof document === 'undefined') return null

  const visible = new Set(visibleIds)
  const folded = selectedIds.filter((id) => !visible.has(id)).length

  // D2b — 批量重传 Notion: 起一个 async_jobs resync job (后台串行), watchResyncJob
  // 接管进度 toast + 终态 (不阻塞 / 不依赖本组件存活)。enqueue 本身失败才在此报错。
  async function runResyncBatch(): Promise<void> {
    setResyncConfirm(false)
    if (empty) return
    const ids = [...selectedIds]
    setEnqueuing(true)
    try {
      const res = (await mailApi.email.batchResync(ids)) as JobEnqueueResult
      clear()
      watchResyncJob({ mailApi, queryClient, t, jobId: res.job_id, total: ids.length })
    } catch (err) {
      toastFailure({ title: t('toolbarToast.resyncFailGeneric'), error: err, t })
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
        {folded > 0 && (
          <span className="text-aux text-ink-fg-2">
            {t('batchbar.collapsedNote', { n: folded })}
          </span>
        )}
      </div>

      <div className="w-px h-5 bg-ink-border mx-1" />

      <ActionButton
        icon={
          selectedAllRead ? (
            <Mail size={13} strokeWidth={2} />
          ) : (
            <MailOpen size={13} strokeWidth={2} />
          )
        }
        label={readLabel}
        kbd={<Kbd shortcut="batchToggleRead" className="text-[10px]" />}
        busy={busy}
        onClick={() => runBulk(readLabel, { isRead: !selectedAllRead })}
      />
      <ActionButton
        icon={<Flag size={13} strokeWidth={2} />}
        label={flagLabel}
        kbd={<Kbd shortcut="batchToggleFlag" className="text-[10px]" />}
        busy={busy}
        onClick={() => runBulk(flagLabel, { isFlagged: !selectedAllFlagged })}
      />
      <ActionButton
        icon={<CheckCircle2 size={13} strokeWidth={2} />}
        label={t('batchbar.markDone')}
        kbd={<Kbd shortcut="batchMarkDone" className="text-[10px]" />}
        busy={busy}
        onClick={runMarkDone}
      />
      {canMove && (
        <>
          <ActionButton
            icon={<Archive size={13} strokeWidth={2} />}
            label={t('batchbar.archive')}
            kbd={<Kbd shortcut="batchArchive" className="text-[10px]" />}
            busy={busy}
            onClick={runArchive}
          />
          <span className="relative inline-flex">
            <button
              ref={moveTriggerRef}
              type="button"
              className={ACTION_BTN}
              disabled={busy || empty}
              aria-haspopup="menu"
              aria-expanded={moveOpen}
              onClick={() => setMoveOpen((v) => !v)}
            >
              <FolderInput size={13} strokeWidth={2} />
              <span>{t('batchbar.moveTo')}</span>
            </button>
            <MoveToMenu
              open={moveOpen}
              onClose={() => setMoveOpen(false)}
              triggerRef={moveTriggerRef}
              ids={selectedIds}
              onMove={runMoveTo}
            />
          </span>
        </>
      )}
      <OverflowMenu
        triggerRef={moreRef}
        items={[
          {
            kind: 'action',
            id: 'toggle-pin',
            label: pinLabel,
            icon: selectedAllPinned ? <PinOff size={13} /> : <Pin size={13} />,
            shortcutId: 'batchTogglePin',
            disabled: busy || empty,
            onSelect: runTogglePin
          },
          {
            kind: 'action',
            id: 'resync',
            label: t('batchbar.resyncMenu'),
            disabled: busy || empty,
            onSelect: () => setResyncConfirm(true)
          }
        ]}
      />

      <div className="w-px h-5 bg-ink-border mx-1 ml-auto" />

      <Kbd shortcut="batchExit" />
      <HoverTip asChild text={t('batchbar.exitTooltip')} shortcut="batchExit" portal>
        <button
          type="button"
          className="text-ink-fg-2 hover:text-ink-fg p-1.5 rounded hover:bg-ink-3 active:bg-ink-4 active:scale-[0.96] transition-[color,background-color,transform] duration-fast grid place-items-center"
          aria-label={t('batchbar.exitTooltip')}
          onClick={() => exit()}
        >
          <X size={14} strokeWidth={2} />
        </button>
      </HoverTip>
      <ResyncConfirmDialog
        open={resyncConfirm}
        count={selected}
        returnFocusRef={moreRef}
        onCancel={() => setResyncConfirm(false)}
        onPush={() => void runResyncBatch()}
      />
    </div>,
    document.body
  )
}
