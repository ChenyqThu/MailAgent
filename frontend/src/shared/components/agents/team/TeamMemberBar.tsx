// 成员详情顶上的操作条，每一档都在：左边是谁，右边切档、启用、立即运行，其余在「更多」里。

import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { useAssistantIdentity } from '@shared/assistant/assistantIdentity'
import { ChevronLeft, PlayIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { Switch } from '@shared/components/ui/switch'
import { cn } from '@shared/lib/cn'
import { navEntry, navigateToNavEntry } from '@shared/navigation/registry'
import { useEnvStore } from '@shared/state/env'
import { toastInfo } from '@shared/state/toast'

import { AgentAvatar } from '../AgentAvatar'
import { OFFICIAL_ASSISTANT_AVATAR } from '../agentAvatarIdentity'
import { useAgentRunning } from '../reportRuns'
import { envFlagOn, MAIN_ASSISTANT_SEED } from '../shared'
import type { StartOptions } from '../useRunNowWithFeedback'
import { memberMenuItems } from './memberMenu'
import {
  memberAvatarSeed,
  memberRoleKey,
  memberTabKey,
  type TeamMember,
  type TeamViewTab
} from './teamMembers'
import type { MemberActions } from './useMemberActions'

/** 窄窗单栏时回到清单。 */
export function BackToListButton({ onBack }: { onBack: () => void }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <HoverTip asChild side="bottom" text={t('agents.reports.backToList')}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onBack}
        aria-label={t('agents.reports.backToList')}
        data-team-back
        className="-ml-2 w-7 shrink-0 px-0 text-ink-fg-2"
      >
        <ChevronLeft aria-hidden />
      </Button>
    </HoverTip>
  )
}

export function TeamMemberBar({
  member,
  title,
  tab,
  actions,
  onTab,
  onRun,
  onBack
}: {
  member: TeamMember
  title: string
  tab: TeamViewTab
  actions: MemberActions
  onTab: (tab: TeamViewTab) => void
  onRun: (run: (opts?: StartOptions) => void) => void
  /** 窄窗单栏时的返回入口；宽窗不传。 */
  onBack?: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const identity = useAssistantIdentity()
  const running = useAgentRunning(member.cfg)
  const isMain = member.ref.kind === 'main'
  const { run, toggle, runNeedsEnable } = actions
  // 自己的开关开着、同步总开关没开：不说一声，会以为它在跑。
  const masterOff = useEnvStore(
    (s) =>
      member.cfg?.type === 'project_progress' &&
      member.cfg.enabled &&
      s.state.status === 'ready' &&
      !envFlagOn(s.state.snapshot.values['PROJECT_PROGRESS_SYNC_ENABLED'] ?? '')
  )
  const runLabel = running
    ? t(
        member.cfg?.type === 'report'
          ? 'agents.reports.generating'
          : 'agentSettings.header.starting'
      )
    : t('agentSettings.header.tryRun')

  return (
    <header className="flex h-11 shrink-0 items-center gap-2 pl-4 pr-2.5" data-team-member-bar>
      {onBack != null && <BackToListButton onBack={onBack} />}
      <AgentAvatar
        agentId={isMain ? MAIN_ASSISTANT_SEED : memberAvatarSeed(member)}
        config={isMain ? (identity.avatar ?? OFFICIAL_ASSISTANT_AVATAR) : member.cfg?.avatar}
        size={24}
        title={title}
      />
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <h2 className="min-w-0 truncate text-body font-semibold text-ink-fg" title={title}>
          {title}
        </h2>
        {/* 地方不够时先让名字：角色在列表的分组上也看得到。 */}
        <span className="hidden shrink-0 text-aux text-ink-fg-2 lg:inline">
          {t(memberRoleKey(member))}
        </span>
      </div>
      {isMain && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="shrink-0"
          onClick={() => navigateToNavEntry(navigate, navEntry('sessions'))}
          data-go-chat
        >
          {t('team.goChat')}
        </Button>
      )}
      {member.tabs.length > 1 && (
        <SegmentedControl
          value={tab}
          onChange={(next) => onTab(next as TeamViewTab)}
          ariaLabel={t('team.tabs.aria')}
          options={member.tabs.map((value) => ({ value, label: t(memberTabKey(member, value)) }))}
        />
      )}
      {masterOff && (
        <span className="ml-1 shrink-0 text-aux text-ink-fg-2" data-member-master-off>
          {t('team.list.masterOff')}
        </span>
      )}
      {toggle !== null && (
        <label className="ml-1 flex shrink-0 items-center gap-1.5 text-aux text-ink-fg-2">
          {t('palette.commands.agentEnable')}
          <Switch
            checked={member.cfg?.enabled ?? false}
            aria-label={t('agents.config.enable')}
            onCheckedChange={toggle}
          />
        </label>
      )}
      {(run !== null || runNeedsEnable) && (
        <HoverTip
          asChild
          side="bottom"
          text={runNeedsEnable ? t('agents.custom.runNeedsEnable') : runLabel}
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            pending={running}
            aria-label={runLabel}
            aria-disabled={runNeedsEnable || undefined}
            onClick={() => (run ? onRun(run) : void toastInfo(t('agents.custom.runNeedsEnable')))}
            data-team-run
            className={cn('w-7 shrink-0 px-0 text-ink-fg-2', runNeedsEnable && 'opacity-50')}
          >
            <PlayIcon />
          </Button>
        </HoverTip>
      )}
      <OverflowMenu
        items={memberMenuItems(t, member, actions, { tab, onTab, onRun })}
        width={200}
        maxHeight={440}
      />
    </header>
  )
}
