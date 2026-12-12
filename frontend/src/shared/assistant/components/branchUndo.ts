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

/** 只影响重新加载后显示哪一支：界面上的替换和撤销已经完成，写库失败不把它们报成失败。 */
function markSuperseded(store: BranchStore, ids: string[], superseded: boolean): Promise<void> {
  if (store.sessionId == null || ids.length === 0) return Promise.resolve()
  return store.api.chat.setMessagesSuperseded(store.sessionId, ids, superseded).catch(() => {})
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
  offerUndo({
    title: t(kind === 'regenerate' ? 'chat.branchUndo.regenerated' : 'chat.branchUndo.edited'),
    windowMs: BRANCH_UNDO_MS,
    undo: () => restoreBranch(aui, index, id, store, replacedIds),
    undoneTitle: t('chat.branchUndo.restored')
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
