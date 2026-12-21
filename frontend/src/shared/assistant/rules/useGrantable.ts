import { useEffect, useState } from 'react'

import { queryGrantable } from './taskGrant'

/** 卡片等人决定期间问一次 Gateway：这次调用能不能设为本任务内。读失败按不能。 */
export function useGrantable(toolCallId: string, active: boolean): boolean {
  const [grantable, setGrantable] = useState(false)
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    void queryGrantable(toolCallId, controller.signal).then((ok) => {
      if (!controller.signal.aborted) setGrantable(ok)
    })
    return () => controller.abort()
  }, [toolCallId, active])
  return active && grantable
}
