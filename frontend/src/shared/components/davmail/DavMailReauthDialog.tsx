// DavMail 重新认证弹窗（task 10-28-davmail-self-reauth，design §3）。全局单实例，挂在
// RootLayout；入口（设置 → 账户、看板卡片、认证类通知）只调 `useDavMailReauthStore.openDialog()`。
// 本体逻辑已抽到共享 DavMailAuthFlow（设置弹窗 / 内置部署 / 首次引导三处共用）。

import * as React from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { Dialog } from '@shared/components/ui/dialog'
import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'
import { useDavMailReauthStore } from '@shared/state/davmail-reauth'

import { DavMailAuthFlow } from './DavMailAuthFlow'

export function DavMailReauthDialog(): React.ReactElement {
  const open = useDavMailReauthStore((s) => s.open)
  const openSeq = useDavMailReauthStore((s) => s.openSeq)
  const closeDialog = useDavMailReauthStore((s) => s.closeDialog)
  return (
    <Dialog open={open} onOpenChange={(v) => !v && closeDialog()}>
      {/* `key={openSeq}`：每次打开都是全新的会话与输入框（理由见 state/feedback.ts 同名字段）。 */}
      <DavMailReauthBody key={openSeq} onClose={closeDialog} />
    </Dialog>
  )
}

function DavMailReauthBody({ onClose }: { onClose: () => void }): React.ReactElement {
  const api = useMailApi()
  const queryClient = useQueryClient()

  return (
    <DavMailAuthFlow
      variant="dialog"
      mode="reauth"
      onClose={onClose}
      startAuth={() => api.davmail.startReauth()}
      completeAuth={(sessionId, callback) => api.davmail.completeReauth(sessionId, callback)}
      onSuccess={() => {
        void queryClient.invalidateQueries({ queryKey: qk.admin.davmailHealth() })
        void queryClient.invalidateQueries({ queryKey: qk.admin.systemAlerts() })
      }}
    />
  )
}
