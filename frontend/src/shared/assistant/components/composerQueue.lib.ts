// 排队模式的判据和入队动作：回车、发送按钮共用，守卫按入口各自判。

import type { useAui } from '@assistant-ui/react'

import type { ChatComposerControls } from './composerControlsContext'

/** 「这一轮说的话进队列而不是直接发」。判据由宿主给（run 在跑 / 后台在跑 / 有待决审批）。 */
export function isQueueModeActive(controls: ChatComposerControls | null): boolean {
  return controls?.queuedInputEnabled === true && controls.queueModeActive === true
}

/** 入队并清空输入；没排上队就把文字放回来（等待期间又写了字时，放在它前面）。
 *  Enter 与发送按钮共用的是**入队动作本身**；守卫按入口不同：Enter 那条多一道 trigger popover
 *  守卫（`@` / `/` 候选列表要用 Enter 选中），点击没有这重歧义。`sendDisabled` 两条路径都受约束。 */
export async function enqueueComposerText(
  aui: ReturnType<typeof useAui>,
  controls: ChatComposerControls | null
): Promise<void> {
  const text = aui.composer.getState().text.trim()
  if (text === '' || controls?.onEnqueueQueuedInput === undefined) return
  const queued = controls.onEnqueueQueuedInput(text)
  aui.composer.setText('')
  if ((await queued) !== false) return
  const written = aui.composer.getState().text
  aui.composer.setText(written.trim() === '' ? text : `${text}\n\n${written}`)
}
