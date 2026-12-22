// 待回复里先不显示的邮件，按邮件编号记：同一条线程来了新信，那一行照样出现。

import { setDeferredHidden } from '@shared/lib/deferredCommit'
import { useComposeStore } from '@shared/state/compose'

export const TODAY_REPLY_HIDE_SCOPE = 'today-reply'

/** 发出以后要等这封回复同步回来，后端才知道已经回过。一直没等到就放回列表，不能把信藏没了。 */
const SENT_HIDE_MS = 10 * 60_000

/** 回复已经发出：先从待回复里去掉 `ids`。撤销发送会重新打开这封回复，那时就放回来。 */
export function hideAnswered(internalId: number, ids: readonly number[]): void {
  setDeferredHidden(TODAY_REPLY_HIDE_SCOPE, ids, true)
  const restore = (): void => {
    clearTimeout(timer)
    unsubscribe()
    setDeferredHidden(TODAY_REPLY_HIDE_SCOPE, ids, false)
  }
  const timer = setTimeout(restore, SENT_HIDE_MS)
  const unsubscribe = useComposeStore.subscribe((s) => {
    if (
      s.open &&
      s.internalId !== null &&
      (s.internalId === internalId || ids.includes(s.internalId))
    )
      restore()
  })
}
