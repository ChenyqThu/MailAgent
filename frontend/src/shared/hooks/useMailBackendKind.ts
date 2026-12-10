// 当前的邮件源。env store 平时只在设置页打开时加载，这里按需拉一次。

import { useEffect } from 'react'

import { MAIL_BACKEND_KINDS, type MailBackendKind } from '@shared/lib/mailBackend'
import { useEnvStore } from '@shared/state/env'

/** 还没读到、读取失败（包括网页版读不到本机 .env）时返回 null。 */
export function useMailBackendKind(): MailBackendKind | null {
  const raw = useEnvStore((s) =>
    s.state.status === 'ready' ? (s.state.snapshot.values['MAILAGENT_BACKEND'] ?? '') : null
  )
  useEffect(() => {
    if (useEnvStore.getState().state.status === 'idle') void useEnvStore.getState().refresh()
  }, [])
  if (raw === null) return null
  // 没配置时后端用的就是 applescript（config.py 默认值）。
  const kind = raw.trim().toLowerCase() || 'applescript'
  return MAIL_BACKEND_KINDS.find((k) => k === kind) ?? null
}
