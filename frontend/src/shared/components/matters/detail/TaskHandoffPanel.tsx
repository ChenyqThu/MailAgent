// 「交给助手」点开之后：由谁来做、怎么做。两项都有默认值，可以直接确认。

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { getProactiveSettings } from '@shared/api/assistant'
import type { ReportAgentConfig } from '@shared/api/types'
import type { MatterItem, MatterItemExecProfile } from '@shared/api/types/matter'
import { Button } from '@shared/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@shared/components/ui/select'
import { qk } from '@shared/lib/queryKeys'

import { MATTER_EXEC_PROFILE_OPTIONS } from '../matterDispatchVocab'
import { isEscapeKey } from '../matterKeys'
import { BUILTIN_EXECUTOR, executorLabel } from './executors'

const SETTINGS_STALE_MS = 30_000

export function TaskHandoffPanel({
  item,
  agents,
  pending,
  blocked,
  onProfileChange,
  onConfirm,
  onClose
}: {
  item: MatterItem
  agents: readonly ReportAgentConfig[]
  pending: boolean
  /** 打开之后才被没完成的前置任务挡住 */
  blocked: boolean
  /** 改的是这条任务自己的设置，确认时不再单独传 */
  onProfileChange(profile: MatterItemExecProfile): void
  onConfirm(executorId: string): void
  onClose(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const [executorId, setExecutorId] = useState<string>(BUILTIN_EXECUTOR)
  // 没选过的任务按放手程度定（执行者单独设过用单独的），和服务端的取法一致。
  const settings = useQuery({
    queryKey: qk.assistant.settings(),
    queryFn: getProactiveSettings,
    staleTime: SETTINGS_STALE_MS,
    enabled: !item.exec_profile
  })
  const autonomy = settings.data?.agent_autonomy?.[executorId] ?? settings.data?.autonomy
  const profile =
    item.exec_profile ?? (autonomy && (autonomy === 'proactive' ? 'autonomous' : 'propose_only'))

  return (
    <div
      role="group"
      aria-label={t('matters.dispatch.start')}
      data-testid="task-handoff-panel"
      onKeyDown={(event) => {
        if (!isEscapeKey(event) || event.defaultPrevented) return
        event.stopPropagation()
        onClose()
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <Select value={executorId} onValueChange={setExecutorId}>
        <SelectTrigger
          aria-label={t('matters.dispatch.executor')}
          className="h-8 w-auto min-w-[8rem] gap-1 text-aux"
        >
          {executorLabel(executorId, agents, t)}
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={BUILTIN_EXECUTOR}>{t('matters.dispatch.builtinExecutor')}</SelectItem>
          {agents.map((agent) => (
            <SelectItem key={agent.id} value={agent.id}>
              {agent.title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={profile ?? ''}
        onValueChange={(next) => onProfileChange(next as MatterItemExecProfile)}
      >
        <SelectTrigger
          aria-label={t('matters.dispatch.profile')}
          className="h-8 w-auto min-w-[8rem] gap-1 text-aux"
        >
          {profile
            ? t(`matters.dispatch.profiles.${profile}`)
            : t('matters.dispatch.profileFromSettings')}
        </SelectTrigger>
        <SelectContent>
          {/* 词表里有三档，这里只给两档：`edit_with_approval` 和 `propose_only` 的行为没有差别，
              摆出来就是假选项。 */}
          {MATTER_EXEC_PROFILE_OPTIONS.map((option) => (
            <SelectItem key={option} value={option}>
              <span className="flex flex-col">
                <span>{t(`matters.dispatch.profiles.${option}`)}</span>
                <span className="text-aux text-ink-fg-3">
                  {t(`matters.dispatch.profileHints.${option}`)}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={blocked}
        pending={pending}
        onClick={() => onConfirm(executorId)}
        className="h-8 px-3 text-aux"
      >
        {t('matters.dispatch.confirm')}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={onClose}
        className="h-8 px-3 text-aux"
      >
        {t('matters.actions.cancel')}
      </Button>
    </div>
  )
}
