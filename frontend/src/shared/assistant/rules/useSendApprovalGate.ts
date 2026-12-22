import { useEffect, useState } from 'react'

import { querySendApproval } from './taskGrant'

/** 只在最后这几分钟显示倒计时：批准的有效期有两个小时，一直挂着倒数只是干扰。 */
const COUNTDOWN_WINDOW_MS = 5 * 60 * 1000

/**
 * 发送卡等人决定期间问一次 Gateway：能不能设为本任务内、还有多久到期。
 *
 * `remainingMs` 只在快到期（最后几分钟）和已到期（0）时有值；离到期还早、或到期时间问不到时是
 * null，卡片照常可以批准，过没过期由 Gateway 执行时判。
 */
export function useSendApprovalGate(
  toolCallId: string,
  active: boolean
): { grantable: boolean; remainingMs: number | null } {
  const [grantable, setGrantable] = useState(false)
  const [deadline, setDeadline] = useState<number | null>(null)
  const [remainingMs, setRemainingMs] = useState<number | null>(null)

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    void querySendApproval(toolCallId, controller.signal).then((gate) => {
      if (controller.signal.aborted) return
      setGrantable(gate.grantable)
      setDeadline(gate.expiresInMs === null ? null : Date.now() + gate.expiresInMs)
    })
    return () => controller.abort()
  }, [toolCallId, active])

  useEffect(() => {
    if (!active || deadline === null) return
    const tick = (): void => {
      const left = Math.max(0, deadline - Date.now())
      setRemainingMs(left > COUNTDOWN_WINDOW_MS ? null : left)
    }
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [active, deadline])

  return { grantable: active && grantable, remainingMs: active ? remainingMs : null }
}
