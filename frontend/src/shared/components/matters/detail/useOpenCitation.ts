import { useNavigate } from '@tanstack/react-router'

import type { MatterResourceListItem } from '@shared/api/types/matter'
import { useActiveEmail } from '@shared/state/active-email'

import { resolveMatterCitationTarget } from '../navigation'

/** 打开提案里引用的资料：邮件去邮件页看原信，其余交给资料抽屉。 */
export function useOpenCitation(
  onDrawer: (item: MatterResourceListItem) => void
): (item: MatterResourceListItem) => void {
  const navigate = useNavigate()
  const setActiveEmail = useActiveEmail((state) => state.setActive)
  return (item) => {
    const target = resolveMatterCitationTarget(item)
    if (target.kind === 'email') {
      // navTarget：跨域跳转目标可能不在收件箱列表里，不豁免会被 active-reset 抢走
      //（抢走 = 刚开出来的邮件标签被 replace 成第一封）。
      setActiveEmail(target.emailId, { navTarget: true })
      void navigate({ to: '/' })
      return
    }
    onDrawer(target.item)
  }
}
