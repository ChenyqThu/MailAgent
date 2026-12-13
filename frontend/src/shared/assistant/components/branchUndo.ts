// 重新生成、编辑提问之后的「撤销」。新回复是同一位置上的另一个分支，原来那一支还留在 runtime 里；
// 撤销 = 停掉还在生成的新回复，再切回原来那一支。
//
// 库里只做软标记（ai_chat.db v34 superseded_at），不删：替换时把原来那一支标成已替换，重新加载
// 对话就只看到新回复；撤销时翻回来，并把新的那一支标掉。

import { useAui } from '@assistant-ui/react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import type { MailApi } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { offerUndo } from '@shared/lib/deferredCommit'
import { useToastStore } from '@shared/state/toast'
import { useChatComposerControls } from './composerControlsContext'

export const BRANCH_UNDO_MS = 8_000
/** 停止生成后等 runtime 退出运行态的上限。超过就当撤销失败，不切分支。 */
const STOP_WAIT_MS = 5_000

type Aui = ReturnType<typeof useAui>

/** 记到哪个会话。sessionId 为空（还没建会话、邮件面的旧对话）时不记。 */
export interface BranchStore {
  api: MailApi
  sessionId: number | null | undefined
}

/** 从 index 起、当前显示的那一支上的消息 id。 */
function branchIdsFrom(aui: Aui, index: number): string[] {
  return aui.thread
    .getState()
    .messages.slice(index)
    .map((m) => m.id)
}

/** 标记之后还会补标多久。覆盖一条回复从生成完到落库的时间。 */
export const BRANCH_MARK_RETRY_MS = 10 * 60_000

interface PendingMarks {
  /** 界面消息 id → 最后一次要求的标记。 */
  marks: Map<string, boolean>
  dispose: () => void
  timer?: ReturnType<typeof setTimeout>
}

// 标记时回复的行可能还没落库（主进程还在写），那次更新会落空。按会话记下最后一次的意图，
// 这个会话每落库一次就整组再发一遍；标记是幂等的，重发无害。
const pendingMarks = new Map<number, PendingMarks>()

function dropPendingMarks(sessionId: number): void {
  const entry = pendingMarks.get(sessionId)
  if (!entry) return
  clearTimeout(entry.timer)
  entry.dispose()
  pendingMarks.delete(sessionId)
}

function sendMarks(
  store: BranchStore,
  sessionId: number,
  ids: string[],
  superseded: boolean
): Promise<void> {
  return store.api.chat.setMessagesSuperseded(sessionId, ids, superseded).catch(() => {})
}

function rememberMarks(
  store: BranchStore,
  sessionId: number,
  ids: string[],
  superseded: boolean
): void {
  let entry = pendingMarks.get(sessionId)
  if (!entry) {
    // 远程 web 版没有落库广播，只能做一次。
    const dispose = store.api.chat.onTurnPersisted?.((payload) => {
      const current = pendingMarks.get(sessionId)
      if (payload.sessionId !== sessionId || !current) return
      for (const value of [true, false]) {
        const group = [...current.marks].filter(([, v]) => v === value).map(([id]) => id)
        if (group.length > 0) void sendMarks(store, sessionId, group, value)
      }
    })
    if (!dispose) return
    entry = { marks: new Map(), dispose }
    pendingMarks.set(sessionId, entry)
  }
  for (const id of ids) entry.marks.set(id, superseded)
  clearTimeout(entry.timer)
  entry.timer = setTimeout(() => dropPendingMarks(sessionId), BRANCH_MARK_RETRY_MS)
}

/** 测试用：清掉所有待补标的记录。 */
export function __resetBranchMarks(): void {
  for (const sessionId of [...pendingMarks.keys()]) dropPendingMarks(sessionId)
}

/** 只影响重新加载后显示哪一支：界面上的替换和撤销已经完成，写库失败不把它们报成失败。 */
function markSuperseded(store: BranchStore, ids: string[], superseded: boolean): Promise<void> {
  if (store.sessionId == null || ids.length === 0) return Promise.resolve()
  rememberMarks(store, store.sessionId, ids, superseded)
  return sendMarks(store, store.sessionId, ids, superseded)
}

async function restoreBranch(
  aui: Aui,
  index: number,
  branchId: string,
  store: BranchStore,
  replacedIds: string[]
): Promise<void> {
  if (aui.thread.getState().isRunning) {
    aui.thread.cancelRun()
    const deadline = Date.now() + STOP_WAIT_MS
    while (aui.thread.getState().isRunning) {
      if (Date.now() > deadline) throw new Error('the replacing reply did not stop')
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  const discardedIds = branchIdsFrom(aui, index)
  aui.thread.message({ index }).switchToBranch({ branchId })
  await Promise.all([
    markSuperseded(store, discardedIds, true),
    markSuperseded(store, replacedIds, false)
  ])
}

/**
 * 新回复中途停止或出错时，这一轮不会落库（chatRunPersist 跳过中止的一轮）。原来那一支要翻回来，
 * 否则重新打开对话时这条提问下面什么都没有。正常生成完（含停在待批准）才保留「已替换」。
 */
function keepOriginalIfUnfinished(
  aui: Aui,
  t: TFunction,
  store: BranchStore,
  replacedIds: string[],
  opts: { isUndone: () => boolean; undoToastId: number; restore: () => Promise<void> }
): void {
  let sawRun = aui.thread.getState().isRunning
  const stop = (): void => {
    unsubscribe()
    clearTimeout(timer)
  }
  const unsubscribe = aui.subscribe(() => {
    const state = aui.thread.getState()
    if (state.isRunning) {
      sawRun = true
      return
    }
    if (!sawRun) return
    stop()
    if (opts.isUndone()) return
    const last = state.messages[state.messages.length - 1]
    const status = last?.role === 'assistant' ? last.status : undefined
    const failed = status?.type === 'incomplete' && status.reason === 'error'
    const stopped = status?.type === 'incomplete' && status.reason === 'cancelled'
    if (last?.role === 'assistant' && !failed && !stopped) return
    void markSuperseded(store, replacedIds, false)
    useToastStore.getState().dismiss(opts.undoToastId)
    useToastStore.getState().push({
      title: t(failed ? 'chat.branchUndo.failedKept' : 'chat.branchUndo.stoppedKept'),
      ttlMs: BRANCH_UNDO_MS,
      action: { label: t('chat.branchUndo.showOriginal'), onClick: () => void opts.restore() }
    })
  })
  // 一直没开始（编辑后没发出去）或会话被关掉，都不再等。
  const timer = setTimeout(stop, BRANCH_MARK_RETRY_MS)
}

/** 必须在替换发生之前调用：此刻显示的还是原来那一支。 */
function offerBranchUndo(
  aui: Aui,
  t: TFunction,
  store: BranchStore,
  kind: 'regenerate' | 'edit',
  { id, index }: { id: string; index: number }
): void {
  const replacedIds = branchIdsFrom(aui, index)
  void markSuperseded(store, replacedIds, true)
  let undone = false
  const restore = (): Promise<void> => {
    undone = true
    return restoreBranch(aui, index, id, store, replacedIds)
  }
  const undoToastId = offerUndo({
    title: t(kind === 'regenerate' ? 'chat.branchUndo.regenerated' : 'chat.branchUndo.edited'),
    windowMs: BRANCH_UNDO_MS,
    undo: restore,
    undoneTitle: t('chat.branchUndo.restored')
  })
  keepOriginalIfUnfinished(aui, t, store, replacedIds, {
    isUndone: () => undone,
    undoToastId,
    restore
  })
}

/** 当前对话记到哪个会话（对话面提供的 sessionId）。 */
export function useBranchStore(): BranchStore {
  return { api: useMailApi(), sessionId: useChatComposerControls()?.sessionId }
}

/**
 * 在「重新生成」或编辑后的「更新」按下时调用（消息作用域内）。记下这一条原来的分支，给一个
 * 8 秒的撤销提示。
 */
export function useOfferBranchUndo(kind: 'regenerate' | 'edit'): () => void {
  const aui = useAui()
  const { t } = useTranslation()
  const store = useBranchStore()
  return () => {
    // 编辑框里没有能发出去的内容时，这次「更新」不会替换任何东西。
    if (kind === 'edit' && !aui.composer.getState().canSend) return
    offerBranchUndo(aui, t, store, kind, aui.message.getState())
  }
}

/** 对话作用域里重新生成最后一条回复（⌘K 命令用），与回复下面的按钮一样给 8 秒撤销。 */
export function regenerateLastReply(aui: Aui, t: TFunction, store: BranchStore): void {
  const messages = aui.thread.getState().messages
  const index = messages.length - 1
  const last = messages[index]
  if (last?.role !== 'assistant') return
  offerBranchUndo(aui, t, store, 'regenerate', { id: last.id, index })
  aui.thread.message({ index }).reload()
}
