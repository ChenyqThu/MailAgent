// DavMail 和 Teams 两条通道的数据。各自的小节和页面顶部的「更新于」「刷新」共用。

import { useQuery, type UseQueryResult } from '@tanstack/react-query'

import type { DavMailHealthData } from '@shared/api/types'
import type { TeamsIpcStatus, TeamsStatusResponse } from '@shared/api/teams'
import { useEnvValue } from '@shared/components/settings/tabs/mcp-service/mcpServiceUtils'
import { useTeamsEnabled, useTeamsIpcStatus, useTeamsStatus } from '@shared/components/teams/hooks'
import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'

export function useDavMailChannel(): {
  query: UseQueryResult<DavMailHealthData, Error>
  /** 这台机器有没有 DavMail 这一节。读到数据前按 .env 里选的邮件后端判断。 */
  shown: boolean
} {
  const mailApi = useMailApi()
  const query = useQuery({
    queryKey: qk.admin.davmailHealth(),
    queryFn: () => mailApi.admin.davmailHealth(),
    staleTime: 5_000,
    refetchInterval: 10_000
  })
  const usesDavMail = useEnvValue('MAILAGENT_BACKEND') === 'davmail'
  return { query, shown: query.data ? query.data.enabled : usesDavMail }
}

export function useTeamsChannel(): {
  ipc: TeamsIpcStatus | undefined
  statusQuery: UseQueryResult<TeamsStatusResponse, Error>
  shown: boolean
} {
  const ipc = useTeamsIpcStatus().data
  const teamsEnabled = useTeamsEnabled()
  const enabled = Boolean(teamsEnabled || ipc?.enabled || ipc?.hasSession)
  const statusQuery = useTeamsStatus({
    enabled,
    refetchIntervalMs: enabled ? 10_000 : false
  })
  return { ipc, statusQuery, shown: enabled || statusQuery.data?.enabled === true }
}
