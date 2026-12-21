// 放行窗口的当前秒数；设置还没读到时是 undefined。

import { useQuery } from '@tanstack/react-query'

import { getProactiveSettings } from '@shared/api/assistant'
import { qk } from '@shared/lib/queryKeys'

const STALE_MS = 30_000

export function useSendWindowSeconds(): number | undefined {
  const query = useQuery({
    queryKey: qk.assistant.settings(),
    queryFn: getProactiveSettings,
    staleTime: STALE_MS
  })
  return query.data?.rule_send_window_seconds
}
