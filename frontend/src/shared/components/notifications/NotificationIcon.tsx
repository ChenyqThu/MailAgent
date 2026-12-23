// 一条通知左侧的图标，通知中心和菜单栏小窗共用。
// 图标分类别，颜色只给需要留意和出错的。

import type { NotificationItem } from '@shared/api/types/notifications'
import { FileText, Info, Pencil, ShieldAlert, TriangleAlert } from '@shared/components/icons'

const CATEGORY_ICON: Record<NotificationItem['category'], typeof FileText> = {
  action_required: ShieldAlert,
  reviews: Pencil,
  results: FileText,
  system: TriangleAlert
}

const SEVERITY_CLASS: Record<NotificationItem['severity'], string> = {
  info: 'text-ink-fg-2',
  warn: 'text-warn',
  critical: 'text-fail'
}

export function NotificationIcon({
  item
}: {
  item: Pick<NotificationItem, 'category' | 'severity'>
}): React.ReactElement {
  // system 里也有更新就绪这类纯知会，不用警告三角。
  const Icon =
    item.category === 'system' && item.severity === 'info' ? Info : CATEGORY_ICON[item.category]
  return <Icon size={16} strokeWidth={1.75} className={SEVERITY_CLASS[item.severity]} aria-hidden />
}
