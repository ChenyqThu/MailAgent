import { useTranslation } from 'react-i18next'

import { HoverTip } from '@shared/components/ui/HoverTip'
import { formatDate, formatListTime } from '@shared/format'

/** 会话行和搜索结果行里的时间，写法和邮件列表相同，悬停看完整时间。 */
export function TeamsListTime({ ms }: { ms: number }): React.ReactElement {
  const { i18n } = useTranslation()
  const iso = new Date(ms).toISOString()
  return (
    <HoverTip asChild multiline text={formatDate(iso, i18n.language)}>
      <span>{formatListTime(iso, i18n.language)}</span>
    </HoverTip>
  )
}
