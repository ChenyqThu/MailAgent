// 对话 / 群聊列表的本地搜索：标题、邮件主题、发件人、第一条消息里包含关键词就算命中。

import { useMemo } from 'react'

export interface SessionFilterSource {
  readonly title?: string | null
  readonly email_subject?: string | null
  readonly email_sender?: string | null
  readonly first_user_message?: string | null
}

/** `extra` 补行上看得到、但不在会话字段里的文字（如 Agent 名），传稳定引用。 */
export function useSessionFilter<T extends SessionFilterSource>(
  items: readonly T[],
  query: string,
  extra?: (item: T) => string | null | undefined
): readonly T[] {
  return useMemo(() => {
    const q = query.trim().toLowerCase()
    if (q === '') return items
    return items.filter((s) =>
      [s.title, s.email_subject, s.email_sender, s.first_user_message, extra?.(s)]
        .filter((v): v is string => typeof v === 'string')
        .join(' ')
        .toLowerCase()
        .includes(q)
    )
  }, [items, query, extra])
}
