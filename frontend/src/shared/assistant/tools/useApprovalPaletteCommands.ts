import type { RefObject } from 'react'
import { Check, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { useChatSurfaceVisible } from '@shared/assistant/chatSurfaceVisible'
import { useRegisterPaletteCommands } from '@shared/components/command/registerPaletteCommands'

/** 待批准卡在 ⌘K 里的「去批准」「拒绝」。对话里的卡（CardFrame）和重新打开对话后的待批准卡
 *  （PendingApprovalPanel）共用；卡片所在的对话窗收起时整组不出现。 */
export function useApprovalPaletteCommands(
  cardRef: RefObject<HTMLElement | null>,
  title: string,
  enabled: boolean
): void {
  const { t } = useTranslation()
  const surfaceVisible = useChatSurfaceVisible()
  // ⌘K 里的「批准」只把焦点送到「批准」按钮上，仍要用户在按钮上再按一次 ↩：⌘K 之后顺手的回车
  // 不能直接批准（与卡片自己的误触保护同一个原则）。面板关闭时会把焦点还回去，所以多试几帧。
  const focusApprove = (): void => {
    let frames = 0
    const step = (): void => {
      const button = cardRef.current?.querySelector<HTMLButtonElement>(
        '[data-approval-approve]'
      )
      if (!button || button.disabled) return
      if (document.activeElement !== button) button.focus()
      if (++frames < 10) window.requestAnimationFrame(step)
    }
    step()
  }
  useRegisterPaletteCommands(
    'approvalCard',
    [
      {
        id: 'approve',
        label: t('chat.palette.goApprove', { action: title }),
        keywords: ['approve allow', '批准 同意 允许'],
        icon: Check,
        run: focusApprove
      },
      {
        id: 'reject',
        label: t('chat.palette.reject', { action: title }),
        keywords: ['reject deny', '拒绝 不批准'],
        icon: X,
        shortcut: 'approvalReject',
        run: () =>
          cardRef.current
            ?.querySelector<HTMLButtonElement>('[data-approval-reject]:not(:disabled)')
            ?.click()
      }
    ],
    {
      title: t('chat.palette.approvalGroup', { action: title }),
      enabled: enabled && surfaceVisible
    }
  )
}
