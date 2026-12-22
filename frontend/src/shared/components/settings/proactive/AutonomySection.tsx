// 设置 → 事项 →「放手程度」：总设置两档、这一档会怎么做、哪些事任何一档都要问、自定义 Agent 单独设置。
//
// 🔴 清单里的每一句对应后端和 Gateway 的实际判定（自动开工、自动完成、先写回信、派发的执行档、
// 自定义 Agent 的主动档免卡），改那些判定时这里跟着改。

import * as React from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  getProactiveSettings,
  updateProactiveSettings,
  type ProactiveSettingsDto
} from '@shared/api/assistant'
import type { ReportAgentConfig } from '@shared/api/types/report'
import { AgentAvatar } from '@shared/components/agents/AgentAvatar'
import { QueryBoundary } from '@shared/components/feedback/QueryBoundary'
import {
  AnimatedIconActiveProvider,
  Check,
  CircleHelpIcon,
  Minus,
  SendIcon
} from '@shared/components/icons'
import { useMatterAgentProfiles } from '@shared/components/matters/hooks'
import { RadioGroup, RadioGroupItem } from '@shared/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { useQueryView } from '@shared/hooks/useQueryView'
import { cn } from '@shared/lib/cn'
import { qk } from '@shared/lib/queryKeys'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'

import { Section } from '../parts/Section'

const LEVELS = ['careful', 'proactive'] as const
type Level = (typeof LEVELS)[number]
/** 下拉里「没有单独设过」的值 */
const FOLLOW = 'follow'
const STALE_MS = 30_000

type Outcome = 'do' | 'undo' | 'sureUndo' | 'ask' | 'send' | 'none'

const OUTCOME_ICON: Record<Outcome, React.ComponentType<{ size?: number; className?: string }>> = {
  do: Check,
  undo: Check,
  sureUndo: Check,
  ask: CircleHelpIcon,
  send: SendIcon,
  none: Minus
}

const RULES: readonly ({ id: string } & Record<Level, Outcome>)[] = [
  { id: 'read', careful: 'do', proactive: 'do' },
  { id: 'addTask', careful: 'ask', proactive: 'sureUndo' },
  { id: 'taskResult', careful: 'ask', proactive: 'undo' },
  { id: 'saveDraft', careful: 'none', proactive: 'do' },
  { id: 'replyDraft', careful: 'none', proactive: 'send' },
  { id: 'markDone', careful: 'none', proactive: 'undo' },
  { id: 'agentWrites', careful: 'ask', proactive: 'do' }
]

const ALWAYS_ASK = ['send', 'calendar', 'exec', 'web', 'external'] as const

const BLOCK = 'px-[var(--settings-tile-px,1rem)] py-3'
const HEADING = 'text-aux font-medium text-ink-fg'

export function AutonomySection(): React.ReactElement {
  const { t } = useTranslation()
  const settingsQuery = useQuery({
    queryKey: qk.assistant.settings(),
    queryFn: getProactiveSettings,
    staleTime: STALE_MS
  })
  const view = useQueryView(settingsQuery)
  return (
    <Section
      id={SETTINGS_ANCHORS.mattersAutonomy}
      title={t('settings.autonomy.title')}
      helper={t('settings.autonomy.helper')}
    >
      <QueryBoundary view={view} errorTitle={t('settings.autonomy.loadFailed')} empty={null}>
        {(settings) => <AutonomyBlocks settings={settings} />}
      </QueryBoundary>
    </Section>
  )
}

function AutonomyBlocks({ settings }: { settings: ProactiveSettingsDto }): React.ReactElement {
  const { t } = useTranslation()
  const save = useOptimisticMutation({
    mutationFn: (patch: Partial<ProactiveSettingsDto>) => updateProactiveSettings(patch),
    optimistic: (patch) => [
      patchCache<ProactiveSettingsDto>(qk.assistant.settings(), (cur) => ({ ...cur, ...patch }))
    ],
    errorTitle: t('settings.autonomy.saveFailed')
  })
  const level: Level = settings.autonomy === 'proactive' ? 'proactive' : 'careful'

  return (
    <>
      <RadioGroup
        value={level}
        onValueChange={(next) => save.mutate({ autonomy: next })}
        aria-label={t('settings.autonomy.title')}
        className={cn(BLOCK, 'gap-3')}
      >
        {LEVELS.map((id) => (
          <label key={id} className="flex cursor-pointer items-start gap-2.5">
            <RadioGroupItem value={id} className="mt-[3px] shrink-0" />
            <span className="min-w-0">
              <span className={cn('block', HEADING)}>
                {t(`settings.autonomy.levels.${id}.name`)}
              </span>
              <span className="block text-aux text-ink-fg-2">
                {t(`settings.autonomy.levels.${id}.desc`)}
              </span>
            </span>
          </label>
        ))}
      </RadioGroup>

      <div className={BLOCK}>
        <h3 className={HEADING}>{t('settings.autonomy.rulesTitle')}</h3>
        <ul className="mt-1.5 divide-y divide-ink-border-soft">
          {RULES.map((rule) => {
            const outcome = rule[level]
            const Icon = OUTCOME_ICON[outcome]
            return (
              <li
                key={rule.id}
                data-testid={`autonomy-rule-${rule.id}`}
                className="flex items-start justify-between gap-4 py-1.5 text-aux"
              >
                <span className="min-w-0 text-ink-fg-1">
                  {t(`settings.autonomy.rules.${rule.id}`)}
                </span>
                <span
                  className={cn(
                    'flex shrink-0 items-center gap-1.5',
                    outcome === 'ask' ? 'text-ink-fg' : 'text-ink-fg-2'
                  )}
                >
                  <AnimatedIconActiveProvider active={false}>
                    <Icon size={14} />
                  </AnimatedIconActiveProvider>
                  {t(`settings.autonomy.outcomes.${outcome}`)}
                </span>
              </li>
            )
          })}
        </ul>
      </div>

      <div className={BLOCK}>
        <h3 className={HEADING}>{t('settings.autonomy.alwaysTitle')}</h3>
        <ul className="mt-1.5 text-aux text-ink-fg-1">
          {ALWAYS_ASK.map((id) => (
            <li key={id} className="py-0.5">
              {t(`settings.autonomy.always.${id}`)}
            </li>
          ))}
        </ul>
        <p className="mt-1.5 text-aux text-ink-fg-2">{t('settings.autonomy.alwaysHelper')}</p>
      </div>

      <AgentLevels
        overrides={settings.agent_autonomy}
        onChange={(next) => save.mutate({ agent_autonomy: next })}
      />
    </>
  )
}

/** 启用的自定义 Agent 各自的档位；一个都没有时整块不显示 */
function AgentLevels({
  overrides,
  onChange
}: {
  overrides: ProactiveSettingsDto['agent_autonomy']
  onChange: (next: ProactiveSettingsDto['agent_autonomy']) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const view = useQueryView(useMatterAgentProfiles(), {
    isEmpty: (agents: ReportAgentConfig[]) => !agents.some((agent) => agent.enabled)
  })

  const set = (agentId: string, value: string): void => {
    const next = { ...overrides }
    if (value === FOLLOW) delete next[agentId]
    else next[agentId] = value
    onChange(next)
  }

  return (
    <QueryBoundary
      view={view}
      errorTitle={t('settings.autonomy.agents.loadFailed')}
      empty={null}
      pending={null}
    >
      {(agents) => (
        <div className={BLOCK} data-testid="autonomy-agents">
          <h3 className={HEADING}>{t('settings.autonomy.agents.title')}</h3>
          <p className="text-aux text-ink-fg-2">{t('settings.autonomy.agents.helper')}</p>
          <ul className="mt-1.5">
            {agents
              .filter((agent) => agent.enabled)
              .map((agent) => (
                <li key={agent.id} className="flex items-center gap-2.5 py-1.5">
                  <AgentAvatar agentId={agent.id} config={agent.avatar} size={24} />
                  <span className="min-w-0 flex-1 truncate text-aux text-ink-fg">
                    {agent.title}
                    {agent.description ? (
                      <span className="ml-2 text-ink-fg-3">{agent.description}</span>
                    ) : null}
                  </span>
                  <Select
                    value={overrides[agent.id] ?? FOLLOW}
                    onValueChange={(value) => set(agent.id, value)}
                  >
                    <SelectTrigger
                      className="w-[140px] shrink-0"
                      aria-label={t('settings.autonomy.agents.label', { name: agent.title })}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={FOLLOW}>{t('settings.autonomy.agents.follow')}</SelectItem>
                      {LEVELS.map((id) => (
                        <SelectItem key={id} value={id}>
                          {t(`settings.autonomy.levels.${id}.name`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </li>
              ))}
          </ul>
        </div>
      )}
    </QueryBoundary>
  )
}
