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
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, CheckCircle2, Flag, FolderInput, Mail, MailOpen, X } from 'lucide-react'

import type { JobEnqueueResult } from '@shared/api/types'
import { cn } from '@shared/lib/cn'
import { describeError } from '@shared/lib/describeError'
import { decodeImapUtf7 } from '@shared/lib/imapUtf7'
import { isInboxMailbox } from '@shared/lib/mailboxSemantics'
import { qk } from '@shared/lib/queryKeys'
import { useArchiveEmail, useMoveEmails } from '@shared/hooks/useArchiveEmail'
import {
  MARK_DONE_OPTS,
  useEmailFlagMutation,
  type EmailFlagWrite
} from '@shared/hooks/useEmailFlagMutation'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useMailBackendKind } from '@shared/hooks/useMailBackendKind'
import { isInsideOverlay } from '@shared/hooks/useShortcut'
import type { ShortcutId } from '@shared/keymap'
import { Kbd } from '@shared/components/ui/Kbd'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { useActiveEmail } from '@shared/state/active-email'
import { useBatch } from '@shared/state/batch'
import { isComposerActive } from '@shared/state/compose'
import { useEmailFilter } from '@shared/state/email-filter'
import { useMailApi } from '@shared/hooks/useMailApi'
import { watchResyncJob } from '@shared/state/resyncJob'
import { toastError } from '@shared/state/toast'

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

/** 列表缓存里这些邮件现在所在的文件夹（库里存的名字：收件箱、自定义文件夹的解码路径）。 */
function readMailboxes(client: QueryClient, ids: ReadonlyArray<number>): Map<number, string> {
  const wanted = new Set(ids)
  const found = new Map<number, string>()
  for (const [, data] of client.getQueriesData<unknown>({ queryKey: qk.emails.all() })) {
    if (!Array.isArray(data)) continue
    for (const row of data as Array<{ internal_id?: unknown; mailbox?: unknown }>) {
      const id = row?.internal_id
      if (typeof id !== 'number' || !wanted.has(id) || found.has(id)) continue
      if (typeof row.mailbox === 'string') found.set(id, row.mailbox)
    }
  }
  return found
}

function isInFolder(mailbox: string | undefined, imapName: string, label: string): boolean {
  if (mailbox === undefined) return false
  return imapName === 'INBOX'
    ? isInboxMailbox(mailbox)
    : mailbox === label || mailbox === imapName
}

/** 「移到…」：收件箱和同步列表里的自定义文件夹，选中的邮件已经都在里面的除外。 */
function MoveToMenu({
  disabled,
  selectedIds,
  onMove
}: {
  disabled: boolean
  selectedIds: ReadonlyArray<number>
  onMove: (imapName: string, label: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const customMailbox = useEmailFilter((s) => s.customMailbox)
  const view = useEmailFilter((s) => s.view)
  const foldersQ = useQuery({
    queryKey: qk.folder.whitelist(),
    queryFn: () => mailApi.folder.getWhitelist(),
    staleTime: 30_000
  })
  const here = customMailbox ?? (view === 'inbox' ? 'INBOX' : null)
  // 「全部」「已标旗」里混着各个文件夹的邮件，按每封所在的文件夹排除。
  const mailboxes = open ? [...readMailboxes(queryClient, selectedIds).values()] : []
  const allIn = (f: { imap: string; label: string }): boolean =>
    mailboxes.length === selectedIds.length &&
    mailboxes.every((mailbox) => isInFolder(mailbox, f.imap, f.label))
  const items: PopmenuItem[] = [
    { imap: 'INBOX', label: t('batchbar.moveInbox') },
    ...(foldersQ.data?.folders ?? []).map((imap) => ({ imap, label: decodeImapUtf7(imap) }))
  ]
    .filter((f) => f.imap !== here && f.label !== here && !allIn(f))
    .map((f) => ({
      kind: 'action' as const,
      id: `move-${f.imap}`,
      label: f.label,
      onSelect: () => onMove(f.imap, f.label)
    }))
  return (
    <span className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        className={ACTION_BTN}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <FolderInput size={13} strokeWidth={2} />
        <span>{t('batchbar.moveTo')}</span>
      </button>
      <Popmenu
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={t('batchbar.moveTo')}
        items={
          items.length > 0
            ? items
            : [{ kind: 'label', id: 'none', label: t('batchbar.moveNoFolders') }]
        }
        triggerRef={triggerRef}
        portal
        width={220}
      />
    </span>
  )
}

/** 批量栏上的一个动作按钮，名称旁显示键位。 */
function ActionButton({
  icon,
  label,
  shortcut,
  busy,
  onClick
}: {
  icon: React.ReactNode
  label: string
  shortcut: ShortcutId
  busy: boolean
  onClick: () => void
}): React.ReactElement {
  return (
    <button type="button" className={ACTION_BTN} disabled={busy} aria-busy={busy} onClick={onClick}>
      {icon}
      <span>{label}</span>
      <span aria-hidden>
        <Kbd shortcut={shortcut} className="text-[10px]" />
      </span>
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
  const moveEmails = useMoveEmails()
  const [resyncConfirm, setResyncConfirm] = useState(false)
  const moreRef = useRef<HTMLButtonElement>(null)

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
          ...new Set(parents.flatMap((id) => threads.get(id) ?? []).filter((id) => !ids.includes(id)))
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
    runMove((ids, onFailed) => {
      // 已经在目标文件夹里的不发请求：服务端会当成失败。
      const mailboxes = readMailboxes(queryClient, ids)
      void moveEmails(
        ids.filter((id) => !isInFolder(mailboxes.get(id), imapName, label)),
        {
          title: (n) => t('toolbarToast.movedTo', { n, folder: label }),
          failTitle: t('toolbarToast.moveFail'),
          move: async (id) => {
            const result = (await mailApi.email.move(id, imapName)) as {
              from_mailbox?: string
            } | null
            return result?.from_mailbox
          },
          onFailed
        }
      )
    })

  // 勾选了邮件时，S / U / E / ⇧E 作用于勾选的邮件，与这里的按钮相同。
  const latest = useRef({ runBulk, runMarkDone, runArchive, readLabel, flagLabel })
  useEffect(() => {
    latest.current = { runBulk, runMarkDone, runArchive, readLabel, flagLabel }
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
      (evt: KeyboardEvent) =>
        onBatchKey(evt, () => latest.current.runMarkDone()),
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
        shortcut="batchToggleRead"
        busy={busy}
        onClick={() => runBulk(readLabel, { isRead: !selectedAllRead })}
      />
      <ActionButton
        icon={<Flag size={13} strokeWidth={2} />}
        label={flagLabel}
        shortcut="batchToggleFlag"
        busy={busy}
        onClick={() => runBulk(flagLabel, { isFlagged: !selectedAllFlagged })}
      />
      <ActionButton
        icon={<CheckCircle2 size={13} strokeWidth={2} />}
        label={t('batchbar.markDone')}
        shortcut="batchMarkDone"
        busy={busy}
        onClick={runMarkDone}
      />
      {canMove && (
        <>
          <ActionButton
            icon={<Archive size={13} strokeWidth={2} />}
            label={t('batchbar.archive')}
            shortcut="batchArchive"
            busy={busy}
            onClick={runArchive}
          />
          <MoveToMenu disabled={busy || empty} selectedIds={selectedIds} onMove={runMoveTo} />
        </>
      )}
      <OverflowMenu
        triggerRef={moreRef}
        items={[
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
