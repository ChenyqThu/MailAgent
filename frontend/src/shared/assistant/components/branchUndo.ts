// 重新生成、编辑提问之后的「撤销」。新回复是同一位置上的另一个分支，原来那一支还留在 runtime 里，
// 库里的记录也不删；撤销 = 停掉还在生成的新回复，再切回原来那一支。

import { useAui } from '@assistant-ui/react'
import { useTranslation } from 'react-i18next'

import { offerUndo } from '@shared/lib/deferredCommit'

export const BRANCH_UNDO_MS = 8_000
/** 停止生成后等 runtime 退出运行态的上限。超过就当撤销失败，不切分支。 */
const STOP_WAIT_MS = 5_000

type Aui = ReturnType<typeof useAui>

async function restoreBranch(aui: Aui, index: number, branchId: string): Promise<void> {
  if (aui.thread.getState().isRunning) {
    aui.thread.cancelRun()
    const deadline = Date.now() + STOP_WAIT_MS
    while (aui.thread.getState().isRunning) {
      if (Date.now() > deadline) throw new Error('the replacing reply did not stop')
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  aui.thread.message({ index }).switchToBranch({ branchId })
}

/**
 * 在「重新生成」或编辑后的「更新」按下时调用（消息作用域内）。记下这一条原来的分支，给一个
 * 8 秒的撤销提示。
 */
export function useOfferBranchUndo(kind: 'regenerate' | 'edit'): () => void {
  const aui = useAui()
  const { t } = useTranslation()
  return () => {
    // 编辑框里没有能发出去的内容时，这次「更新」不会替换任何东西。
    if (kind === 'edit' && !aui.composer.getState().canSend) return
    const { id, index } = aui.message.getState()
    offerUndo({
      title: t(kind === 'regenerate' ? 'chat.branchUndo.regenerated' : 'chat.branchUndo.edited'),
      windowMs: BRANCH_UNDO_MS,
      undo: () => restoreBranch(aui, index, id),
      undoneTitle: t('chat.branchUndo.restored')
    })
  }
}
