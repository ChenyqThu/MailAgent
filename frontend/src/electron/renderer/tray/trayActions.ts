// 托盘弹窗里「需要我」分段和主窗口之间的出口。弹窗只有一种动作：发 `tray:action`，
// 由主进程隐藏弹窗并转给主窗口。这里不发任何后端请求；作答只经 createDecisionActions。

import type { DecisionCardModel } from '@shared/decisions/types'
import i18n from '@shared/i18n'
import { toastInfo } from '@shared/state/toast'

/** `tray:opened` 载荷里的 focus：焦点进牌堆还是进快速添加。缺省是牌堆。 */
export type TrayFocusTarget = 'deck' | 'quick-add'

export function parseTrayOpenedFocus(args: readonly unknown[]): TrayFocusTarget {
  for (const arg of args) {
    if (typeof arg !== 'object' || arg === null || !('focus' in arg)) continue
    return arg.focus === 'quick-add' ? 'quick-add' : 'deck'
  }
  return 'deck'
}

/** 不带 id：主窗口只在 id 为正整数时才会标记某条通知已读。 */
function openInMainWindow(link: Record<string, unknown>): void {
  const ipc = (
    window as unknown as {
      electron?: { ipcRenderer?: { invoke(ch: string, arg: unknown): Promise<unknown> } }
    }
  ).electron?.ipcRenderer
  void ipc?.invoke('tray:action', { kind: 'openNotification', payload: { link } })
}

/**
 * 牌面「打开」在托盘里的落点。批准类卡只能打开会话页，由那里现有的审批卡作答；
 * 其余卡有所属事项时打开事项页。
 */
export function openFromTray(card: DecisionCardModel): void {
  const dto = card.dto
  if (!dto) return
  const via = dto.answer_via
  if (dto.kind === 'approve') {
    if (via.session_id === null) {
      toastInfo(i18n.t('decisions.open.noSession'))
      return
    }
    openInMainWindow({ type: 'session', sessionId: via.session_id })
    return
  }
  if (via.matter_public_id) openInMainWindow({ type: 'matter', publicId: via.matter_public_id })
}
