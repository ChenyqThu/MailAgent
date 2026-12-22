// Sprint 12 — floating batch action bar per mockup-inbox.html lines 2547-2596.
// Portaled to document.body so it can use position:fixed without inheriting
// the inbox layout's stacking context (the nav + status bar sit on z-40, so
// the bar's z-40 keeps it above content + below modal overlays).
//
// Visibility is gated entirely on `batch.mode === 'on'` — the bar stays
// mounted (with .hidden class for the fade-out CSS) once the user has
// entered batch mode, even if selection drops to 0. Esc exits.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import {
  Archive,
  CheckCircle2,
  FolderInput,
  LogOut,
  Mail,
  MailOpen,
  PinOff
} from 'lucide-react'

import type { JobEnqueueResult } from '@shared/api/types'
import {
  ArchiveIcon,
  CircleCheckIcon,
  Flag,
  FlagIcon,
  FolderInputIcon,
  MailIcon,
  MailOpenIcon,
  Pin,
  PinIcon,
  PinOffIcon,
  X
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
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
import type { PopmenuItem } from '@shared/components/ui/Popmenu'
import type { ShortcutId } from '@shared/keymap'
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

interface BarAction {
  id: 'read' | 'flag' | 'done' | 'archive' | 'move'
  label: string
  icon: React.ReactNode
  shortcutId?: ShortcutId
}

/** 按钮上的键位、按钮上的文字、「已选 N 封」（只剩数字）依次收起，之后每一档把最后一个动作收进「更多」。 */
const HIDE_KEYS = 1
const HIDE_LABELS = 2
const HIDE_SUMMARY = 3

/** 批量栏放得下多少。先按最宽的一档排，右端的退出按钮超出去就再收一档，都在画出来之前完成。
 *  `content` 是影响宽度的内容，变了就从最宽的一档重排。 */
function useBarFit(
  barRef: React.RefObject<HTMLDivElement | null>,
  endRef: React.RefObject<HTMLButtonElement | null>,
  mounted: boolean,
  content: string,
  max: number
): number {
  const [width, setWidth] = useState(0)
  const key = `${mounted}|${width}|${content}`
  const [fit, setFit] = useState({ key, level: 0 })
  if (fit.key !== key) setFit({ key, level: 0 })
  const { level } = fit

  useEffect(() => {
    const bar = barRef.current
    if (!bar || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setWidth(bar.clientWidth))
    observer.observe(bar)
    return () => observer.disconnect()
  }, [barRef, mounted])

  useLayoutEffect(() => {
    const bar = barRef.current
    const end = endRef.current
    if (!bar || !end || level >= max) return
    const limit = bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight)
    if (end.getBoundingClientRect().right > limit + 1) setFit({ key, level: level + 1 })
  }, [barRef, endRef, key, level, max])

  return level
}

/** 「更多」：栏上放不下的动作排在最前，后面是一直在这里的置顶和覆盖 Notion 页面。 */
function MoreMenu({
  triggerRef,
  tucked,
  pinned,
  disabled,
  onAction,
  onTogglePin,
  onResync
}: {
  triggerRef: React.RefObject<HTMLButtonElement | null>
  tucked: ReadonlyArray<BarAction>
  pinned: boolean
  disabled: boolean
  onAction: (id: BarAction['id']) => void
  onTogglePin: () => void
  onResync: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <OverflowMenu
      triggerRef={triggerRef}
      items={[
        ...tucked.map(
          ({ id, label, icon, shortcutId }): PopmenuItem => ({
            kind: 'action',
            id,
            label,
            icon,
            shortcutId,
            disabled,
            onSelect: () => onAction(id)
          })
        ),
        {
          kind: 'action',
          id: 'toggle-pin',
          label: t(pinned ? 'batchbar.unpin' : 'batchbar.pin'),
          icon: pinned ? <PinOffIcon size={13} /> : <PinIcon size={13} />,
          shortcutId: 'batchTogglePin',
          disabled,
          onSelect: onTogglePin
        },
        {
          kind: 'action',
          id: 'resync',
          label: t('batchbar.resyncMenu'),
          disabled,
          onSelect: onResync
        }
      ]}
    />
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
  const exitRef = useRef<HTMLButtonElement>(null)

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

  const visible = new Set(visibleIds)
  const folded = selectedIds.filter((id) => !visible.has(id)).length

  const actions: BarAction[] = [
    {
      id: 'read',
      label: readLabel,
      icon: selectedAllRead ? <MailIcon /> : <MailOpenIcon />,
      shortcutId: 'batchToggleRead'
    },
    { id: 'flag', label: flagLabel, icon: <FlagIcon />, shortcutId: 'batchToggleFlag' },
    {
      id: 'done',
      label: t('batchbar.markDone'),
      icon: <CircleCheckIcon />,
      shortcutId: 'batchMarkDone'
    }
  ]
  if (canMove) {
    actions.push(
      {
        id: 'archive',
        label: t('batchbar.archive'),
        icon: <ArchiveIcon />,
        shortcutId: 'batchArchive'
      },
      { id: 'move', label: t('batchbar.moveTo'), icon: <FolderInputIcon /> }
    )
  }
  const runAction = (id: BarAction['id']): void => {
    if (id === 'read') runBulk(readLabel, { isRead: !selectedAllRead })
    else if (id === 'flag') runBulk(flagLabel, { isFlagged: !selectedAllFlagged })
    else if (id === 'done') runMarkDone()
    else if (id === 'archive') runArchive()
    else setMoveOpen((v) => !v)
  }
  const level = useBarFit(
    scopeRef,
    exitRef,
    shouldRender,
    [selected, total, folded, ...actions.map((a) => a.label)].join('|'),
    HIDE_SUMMARY + actions.length
  )
  const shown = actions.slice(0, actions.length - Math.max(0, level - HIDE_SUMMARY))
  const tucked = actions.slice(shown.length)

  if (!shouldRender || typeof document === 'undefined') return null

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
      className={cn('floating flex items-center gap-1 whitespace-nowrap', empty && 'batch-empty')}
      role="toolbar"
      aria-label={t('batchbar.aria')}
    >
      <div className="flex items-center gap-2">
        {/* 放不下整句时只剩数字，选了几封始终看得到。 */}
        {level >= HIDE_SUMMARY && (
          <span aria-hidden className="text-aux font-medium tabular-nums text-ink-fg">
            {selected}
          </span>
        )}
        <span
          className={cn('text-aux tabular-nums text-ink-fg', level >= HIDE_SUMMARY && 'sr-only')}
        >
          {t('batchbar.selection', { n: selected })}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="px-1.5 font-normal text-ink-fg-2"
          onClick={() => selectAll(visibleIds)}
        >
          {t('batchbar.selectAll', { n: total })}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="px-1.5 font-normal text-ink-fg-2"
          onClick={() => clear()}
        >
          {t('batchbar.clear')}
        </Button>
        {folded > 0 && (
          <span className={cn('text-aux text-ink-fg-2', level >= HIDE_SUMMARY && 'sr-only')}>
            {t('batchbar.collapsedNote', { n: folded })}
          </span>
        )}
      </div>

      <div className="mx-1 h-5 w-px bg-ink-border" />

      {shown.map((action) => {
        const iconOnly = level >= HIDE_LABELS
        const opensMenu = action.id === 'move'
        const button = (
          <Button
            key={action.id}
            ref={opensMenu ? moveTriggerRef : undefined}
            type="button"
            variant="ghost"
            size="sm"
            className={iconOnly ? 'w-7 px-0' : 'px-2'}
            aria-label={iconOnly ? action.label : undefined}
            aria-haspopup={opensMenu ? 'menu' : undefined}
            aria-expanded={opensMenu ? moveOpen : undefined}
            aria-busy={opensMenu ? undefined : busy}
            disabled={busy || (opensMenu && empty)}
            onClick={() => runAction(action.id)}
          >
            {action.icon}
            {!iconOnly && <span>{action.label}</span>}
            {level < HIDE_KEYS && action.shortcutId && (
              <span aria-hidden>
                <Kbd shortcut={action.shortcutId} />
              </span>
            )}
          </Button>
        )
        if (level < HIDE_KEYS) return button
        // 键位不画在按钮上时放进提示；文字也收起时提示里再带上名称。
        return (
          <HoverTip
            key={action.id}
            asChild
            text={iconOnly ? action.label : ''}
            shortcut={action.shortcutId}
          >
            {button}
          </HoverTip>
        )
      })}
      <MoreMenu
        triggerRef={moreRef}
        tucked={tucked}
        pinned={selectedAllPinned}
        disabled={busy || empty}
        onAction={runAction}
        onTogglePin={runTogglePin}
        onResync={() => setResyncConfirm(true)}
      />
      {canMove && (
        <MoveToMenu
          open={moveOpen}
          onClose={() => setMoveOpen(false)}
          triggerRef={tucked.some((action) => action.id === 'move') ? moreRef : moveTriggerRef}
          ids={selectedIds}
          onMove={runMoveTo}
        />
      )}

      <div className="mx-1 ml-auto h-5 w-px bg-ink-border" />

      {level < HIDE_KEYS && <Kbd shortcut="batchExit" />}
      <HoverTip asChild text={t('batchbar.exitTooltip')} shortcut="batchExit" portal>
        <Button
          ref={exitRef}
          type="button"
          variant="ghost"
          size="sm"
          className="w-7 px-0 text-ink-fg-2"
          aria-label={t('batchbar.exitTooltip')}
          onClick={() => exit()}
        >
          <X />
        </Button>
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
