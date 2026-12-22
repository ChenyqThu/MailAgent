import { Avatar } from '@shared/components/ui/Avatar'
import { ListRow, type ListRowProps } from '@shared/components/ui/ListRow'
import { StatusText } from '@shared/components/ui/StatusText'

import type { Mail } from './data'

/** 邮件列表的一行，用基础组件拼出产品里的全部信息。 */
export function MailRow({
  mail,
  ...row
}: { mail: Mail } & Omit<ListRowProps, 'title'>): React.ReactElement {
  return (
    <ListRow
      leading={<Avatar name={mail.name} id={mail.email} size={32} />}
      title={mail.name}
      meta={mail.time}
      description={<span className={mail.unread ? 'text-ink-fg' : undefined}>{mail.subject}</span>}
      unread={mail.unread}
      {...row}
    >
      <span className="block truncate text-ink-fg-3">{mail.preview}</span>
      <StatusText tone={mail.priority} className="mt-0.5">
        {mail.priorityLabel}
        {mail.action && <span className="text-ink-fg-2"> · {mail.action}</span>}
      </StatusText>
    </ListRow>
  )
}
