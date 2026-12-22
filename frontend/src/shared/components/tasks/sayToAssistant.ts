import type { MatterTask } from '@shared/api/matters'
import i18n from '@shared/i18n'
import { matterTitle } from '@shared/lib/matterTitle'
import { startMatterChatWithPrompt, useAIChatPanel } from '@shared/state/ai-chat-panel'

import { useMatterWorkspace } from '../matters/matterWorkspaceStore'

/** 在右边打开这件事项的对话，带上这条任务，把话发过去。 */
export function sayToAssistant(task: MatterTask, text: string): void {
  useMatterWorkspace.getState().setChatTask({
    matterPublicId: task.matter_public_id,
    itemId: task.id,
    title: task.title
  })
  const { visible, matterTarget, requestChatPrompt } = useAIChatPanel.getState()
  // 对话已经开在这件事项上，就接着说，不另起一段
  if (visible && matterTarget?.id === task.matter_id) {
    requestChatPrompt(text, null)
    return
  }
  startMatterChatWithPrompt(
    {
      id: task.matter_id,
      publicId: task.matter_public_id,
      title: matterTitle(task.matter_title, task.matter_builtin, i18n.t)
    },
    text
  )
}
