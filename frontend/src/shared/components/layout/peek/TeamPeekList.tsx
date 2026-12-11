// 团队域 peek —— 同一组件 `TeamMemberList`（`fluid` 档：占满浮层宽、无右分割线；不出新建行）。
// 数据 = `useReportConfig` + `deriveTeamMembers`（与 TeamWorkspace 同 key）。
// 点行：有运行在等批准的落到那条运行；其余成员走 `useAgentsNavigation.openConfig`（通讯录「去配置」的同一条桥，落设置档）；
// 主 Agent 没有可点名的 id，只切域。

import { useMemo } from 'react'
import { useNavigate } from '@tanstack/react-router'

import { useReportConfig } from '@shared/components/agents/hooks'
import { EARLIEST_PENDING_RECORD, useAgentsNavigation } from '@shared/components/agents/navigation'
import { TeamMemberList } from '@shared/components/agents/team/TeamMemberList'
import { deriveTeamMembers, type TeamMember } from '@shared/components/agents/team/teamMembers'
import { navigateToDomain } from '@shared/navigation/domain-location'

import type { PeekListProps } from './PeekChrome'

export default function TeamPeekList({ onNavigate }: PeekListProps): React.ReactElement {
  const navigate = useNavigate()
  const { agents, isLoading, isError, refetch } = useReportConfig()
  const members = useMemo(() => deriveTeamMembers(agents), [agents])

  return (
    <div className="flex-1 min-h-0 flex flex-col" data-nav-peek-list="agents">
      <TeamMemberList
        members={members}
        selectedKey={null}
        onSelect={(member: TeamMember, toPending: boolean) => {
          if (member.ref.kind === 'agent') {
            const { openConfig, openRecordKey } = useAgentsNavigation.getState()
            if (toPending) openRecordKey(member.ref.agentId, EARLIEST_PENDING_RECORD)
            else openConfig(member.ref.agentId)
          }
          navigateToDomain(navigate, 'agents')
          onNavigate()
        }}
        isLoading={isLoading}
        isError={isError}
        onRetry={refetch}
        fluid
      />
    </div>
  )
}
