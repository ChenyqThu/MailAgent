// 设置 → 事项 →「助手主动」（阶段 2 契约 8、10.5）。
//
// 每次改动只发被改的那一项（部分补丁），乐观更新、失败回滚。跨键约束（工作时段、免打扰起止）
// 在前端先拦一下给出说明，服务端的校验仍是准绳：服务端回 400 时只显示一句本地化的说明，
// 服务端的英文原文不进界面。这一节不放动画。

import * as React from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  getProactiveSettings,
  getProactiveStatus,
  updateProactiveSettings,
  type ProactiveSettingsDto,
  type ProactiveStatusData
} from '@shared/api/assistant'
import { QueryBoundary } from '@shared/components/feedback/QueryBoundary'
import { ModelSelect } from '@shared/components/providers/ModelSelect'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import { Switch } from '@shared/components/ui/switch'
import { FALLBACK_MODELS, useEnabledModels } from '@shared/hooks/useLlmModels'
import { useLlmProviders, useProviderRegistryEnabled } from '@shared/hooks/useLlmProviders'
import { useQueryView, type QueryView } from '@shared/hooks/useQueryView'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'

import { Row } from '../parts/Row'
import { Section } from '../parts/Section'
import { AmbientSettingsBlock } from './AmbientSettingsBlock'
import { formatUsd } from './formatUsd'
import { ProactiveMetricsTable } from './ProactiveMetricsTable'

/** 同契约 8.2 的缺省值；设置里没有存过时服务端返回的就是它 */
const DEFAULT_TRIAGE_MODEL = 'claude-sonnet-5-5'
const CHECK_IN_INTERVALS = [60, 90, 120, 150, 180, 240] as const
const ISO_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const
const STALE_MS = 30_000
const STATUS_POLL_MS = 60_000

type SettingsPatch = Partial<ProactiveSettingsDto>

/** 时区是自由文本：先用运行环境认一下，认不得的名字不发请求 */
function isKnownTimezone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone })
    return true
  } catch {
    return false
  }
}

/** 没有通过前端校验或被服务端拒绝的那一次修改的说明 */
type Problem = { text: string }

export function ProactiveSettingsSection(): React.ReactElement {
  const { t } = useTranslation()
  const settingsQuery = useQuery({
    queryKey: qk.assistant.settings(),
    queryFn: getProactiveSettings,
    staleTime: STALE_MS
  })
  const view = useQueryView(settingsQuery)
  return (
    <>
      <Section title={t('settings.proactive.title')} helper={t('settings.proactive.helper')}>
        <QueryBoundary view={view} errorTitle={t('settings.proactive.loadFailed')} empty={null}>
          {(settings) => <SettingsRows settings={settings} />}
        </QueryBoundary>
      </Section>
      <ProactiveMetricsTable />
    </>
  )
}

/**
 * 保存失败时加一：服务端很快拒绝时，乐观值和回滚值可能在同一次渲染里抵消，输入框的值没变，
 * 里面敲的内容就留着；这个序号让输入框无论如何都重新挂载。
 */
const FailureRevision = React.createContext(0)

/** 失焦或回车时提交；值被前端拒绝时把输入框拨回当前值 */
function CommitInput({
  value,
  onCommit,
  ...props
}: {
  value: string
  onCommit: (next: string) => boolean
} & Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'value' | 'defaultValue' | 'onBlur'
>): React.ReactElement {
  const failures = React.useContext(FailureRevision)
  return (
    <Input
      // 值变了（乐观更新或回滚）就重新挂载，输入框跟着显示新值
      key={`${value}:${failures}`}
      defaultValue={value}
      onBlur={(event) => {
        const next = event.currentTarget.value
        if (next !== value && !onCommit(next)) event.currentTarget.value = value
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
      }}
      {...props}
    />
  )
}

function SettingsRows({ settings }: { settings: ProactiveSettingsDto }): React.ReactElement {
  const { t, i18n } = useTranslation()
  const client = useQueryClient()
  const [problem, setProblem] = React.useState<Problem | null>(null)
  const [failures, setFailures] = React.useState(0)
  // query-optional: 当前生效的时区只是展示信息，读不出来时退回设置里存的值
  const statusQuery = useQuery({
    queryKey: qk.assistant.status(),
    queryFn: getProactiveStatus,
    staleTime: STALE_MS,
    refetchInterval: STATUS_POLL_MS,
    refetchOnWindowFocus: true
  })

  const save = useMutation({
    mutationFn: (patch: SettingsPatch) => updateProactiveSettings(patch),
    onMutate: async (patch) => {
      await client.cancelQueries({ queryKey: qk.assistant.settings() })
      const prev = client.getQueryData<ProactiveSettingsDto>(qk.assistant.settings())
      client.setQueryData<ProactiveSettingsDto>(qk.assistant.settings(), (cur) =>
        cur ? { ...cur, ...patch } : cur
      )
      return { prev }
    },
    onError: (error, patch, context) => {
      setFailures((n) => n + 1)
      const prev = context?.prev
      // 只还原这次失败的键，而且只在它还是这次的乐观值时还原：请求在途时又改过的键（别的项或同一项）
      // 不能被整份旧值盖掉
      if (prev)
        client.setQueryData<ProactiveSettingsDto>(qk.assistant.settings(), (cur) => {
          if (!cur) return cur
          const reverted = Object.fromEntries(
            Object.entries(patch)
              .filter(([key, value]) => cur[key as keyof ProactiveSettingsDto] === value)
              .map(([key]) => [key, prev[key as keyof ProactiveSettingsDto]])
          )
          return { ...cur, ...reverted }
        })
      if (asWriteError(error).code === 'E_INVALID_ARG')
        setProblem({ text: t('settings.proactive.rejected') })
      else toastFailure({ title: t('settings.proactive.saveFailed'), error, t })
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: qk.assistant.settings() })
      void client.invalidateQueries({ queryKey: qk.assistant.status() })
    }
  })

  const apply = (patch: SettingsPatch): true => {
    setProblem(null)
    save.mutate(patch)
    return true
  }
  const reject = (key: string): false => {
    setProblem({ text: t(key) })
    return false
  }

  const weekday = (day: number, width: 'short' | 'long'): string =>
    // 2024-01-01 是星期一，ISO 星期几 1 到 7 依次往后数
    new Intl.DateTimeFormat(i18n.language, { weekday: width, timeZone: 'UTC' }).format(
      Date.UTC(2024, 0, day)
    )

  const commitTime = (key: 'brief_time', next: string): boolean =>
    next === '' ? reject('settings.proactive.timeInvalid') : apply({ [key]: next })
  const commitWork = (key: 'work_start' | 'work_end', next: string): boolean => {
    if (next === '') return reject('settings.proactive.timeInvalid')
    const start = key === 'work_start' ? next : settings.work_start
    const end = key === 'work_end' ? next : settings.work_end
    return end <= start ? reject('settings.proactive.work.order') : apply({ [key]: next })
  }
  const commitQuiet = (key: 'quiet_start' | 'quiet_end', next: string): boolean => {
    if (next === '') return reject('settings.proactive.timeInvalid')
    const start = key === 'quiet_start' ? next : settings.quiet_start
    const end = key === 'quiet_end' ? next : settings.quiet_end
    return start === end ? reject('settings.proactive.quiet.same') : apply({ [key]: next })
  }

  const statusView = useQueryView(statusQuery)
  const effectiveTimezone = statusQuery.data?.timezone ?? settings.timezone
  // 状态还没读到（或服务端较旧没有这个字段）时不显示这句，不当成 0
  const taskSpent = statusQuery.data?.task_budget?.spent_usd

  return (
    <FailureRevision.Provider value={failures}>
      {problem !== null && (
        <div
          role="alert"
          className="px-[var(--settings-tile-px,1rem)] py-2.5 text-aux text-warn"
          data-testid="proactive-problem"
        >
          {problem.text}
        </div>
      )}

      <Row
        label={t('settings.proactive.paused.label')}
        helper={t('settings.proactive.paused.helper')}
      >
        <Switch
          checked={settings.paused}
          aria-label={t('settings.proactive.paused.label')}
          onCheckedChange={(checked) => apply({ paused: checked })}
        />
      </Row>

      <Row
        label={t('settings.proactive.model.label')}
        helper={t('settings.proactive.model.helper')}
      >
        <TriageModelSelect
          value={settings.triage_model}
          onChange={(model) => apply({ triage_model: model })}
        />
      </Row>

      <Row
        label={t('settings.proactive.budget.label')}
        helper={t('settings.proactive.budget.helper')}
        htmlFor="proactive-budget"
      >
        <CommitInput
          id="proactive-budget"
          type="number"
          min={0.5}
          max={500}
          step={0.5}
          value={String(settings.daily_budget_usd)}
          className="h-8 w-28 text-aux"
          onCommit={(next) => {
            const value = Number(next)
            return next.trim() !== '' && value >= 0.5 && value <= 500 && Number.isInteger(value * 2)
              ? apply({ daily_budget_usd: value })
              : reject('settings.proactive.budget.invalid')
          }}
        />
      </Row>

      <Row
        label={t('settings.proactive.taskBudget.label')}
        helper={t('settings.proactive.taskBudget.helper')}
        htmlFor="proactive-task-budget"
      >
        <CommitInput
          id="proactive-task-budget"
          type="number"
          min={0.5}
          max={100}
          step={0.5}
          value={String(settings.task_budget_usd)}
          className="h-8 w-28 text-aux"
          onCommit={(next) => {
            const value = Number(next)
            return next.trim() !== '' && value >= 0.5 && value <= 100 && Number.isInteger(value * 2)
              ? apply({ task_budget_usd: value })
              : reject('settings.proactive.taskBudget.invalid')
          }}
        />
      </Row>

      <Row
        label={t('settings.proactive.taskDaily.label')}
        helper={
          <>
            <span className="block">{t('settings.proactive.taskDaily.helper')}</span>
            {taskSpent !== undefined && (
              <span className="block" data-testid="proactive-task-spent">
                {t('settings.proactive.taskDaily.spent', {
                  spent: formatUsd(taskSpent),
                  limit: formatUsd(settings.task_daily_budget_usd)
                })}
              </span>
            )}
          </>
        }
        htmlFor="proactive-task-daily"
      >
        <CommitInput
          id="proactive-task-daily"
          type="number"
          min={1}
          max={500}
          step={0.5}
          value={String(settings.task_daily_budget_usd)}
          className="h-8 w-28 text-aux"
          onCommit={(next) => {
            const value = Number(next)
            return next.trim() !== '' && value >= 1 && value <= 500 && Number.isInteger(value * 2)
              ? apply({ task_daily_budget_usd: value })
              : reject('settings.proactive.taskDaily.invalid')
          }}
        />
      </Row>

      <Row
        label={t('settings.proactive.limit.label')}
        helper={
          <>
            <span className="block">{t('settings.proactive.limit.helper')}</span>
            {settings.daily_notification_limit === 0 && (
              <span className="block" data-testid="proactive-limit-zero">
                {t('settings.proactive.limit.zero')}
              </span>
            )}
          </>
        }
        htmlFor="proactive-limit"
      >
        <CommitInput
          id="proactive-limit"
          type="number"
          min={0}
          max={20}
          step={1}
          value={String(settings.daily_notification_limit)}
          className="h-8 w-28 text-aux"
          onCommit={(next) => {
            const value = Number(next)
            return next.trim() !== '' && Number.isInteger(value) && value >= 0 && value <= 20
              ? apply({ daily_notification_limit: value })
              : reject('settings.proactive.limit.invalid')
          }}
        />
      </Row>

      <Row
        label={t('settings.proactive.workDays.label')}
        helper={
          settings.work_days.length === 0
            ? t('settings.proactive.workDays.empty')
            : t('settings.proactive.workDays.helper')
        }
      >
        <div className="flex items-center gap-2.5">
          {ISO_WEEKDAYS.map((day) => (
            <label key={day} className="flex flex-col items-center gap-1 text-aux text-ink-fg-2">
              <span aria-hidden>{weekday(day, 'short')}</span>
              <Switch
                checked={settings.work_days.includes(day)}
                aria-label={weekday(day, 'long')}
                onCheckedChange={(checked) =>
                  apply({
                    work_days: ISO_WEEKDAYS.filter((d) =>
                      d === day ? checked : settings.work_days.includes(d)
                    )
                  })
                }
              />
            </label>
          ))}
        </div>
      </Row>

      <Row label={t('settings.proactive.work.label')} helper={t('settings.proactive.work.helper')}>
        <div className="flex items-center gap-2">
          <CommitInput
            type="time"
            aria-label={t('settings.proactive.work.start')}
            value={settings.work_start}
            className="h-8 w-28 text-aux"
            onCommit={(next) => commitWork('work_start', next)}
          />
          <span className="text-aux text-ink-fg-3" aria-hidden>
            {t('settings.proactive.to')}
          </span>
          <CommitInput
            type="time"
            aria-label={t('settings.proactive.work.end')}
            value={settings.work_end}
            className="h-8 w-28 text-aux"
            onCommit={(next) => commitWork('work_end', next)}
          />
        </div>
      </Row>

      <Row
        label={t('settings.proactive.quiet.label')}
        helper={t('settings.proactive.quiet.helper')}
      >
        <div className="flex items-center gap-2">
          <Switch
            checked={settings.quiet_enabled}
            aria-label={t('settings.proactive.quiet.label')}
            onCheckedChange={(checked) => apply({ quiet_enabled: checked })}
          />
          <CommitInput
            type="time"
            aria-label={t('settings.proactive.quiet.start')}
            value={settings.quiet_start}
            disabled={!settings.quiet_enabled}
            className="h-8 w-28 text-aux"
            onCommit={(next) => commitQuiet('quiet_start', next)}
          />
          <span className="text-aux text-ink-fg-3" aria-hidden>
            {t('settings.proactive.to')}
          </span>
          <CommitInput
            type="time"
            aria-label={t('settings.proactive.quiet.end')}
            value={settings.quiet_end}
            disabled={!settings.quiet_enabled}
            className="h-8 w-28 text-aux"
            onCommit={(next) => commitQuiet('quiet_end', next)}
          />
        </div>
      </Row>

      <Row
        label={t('settings.proactive.brief.label')}
        helper={t('settings.proactive.brief.helper')}
        htmlFor="proactive-brief-time"
      >
        <CommitInput
          id="proactive-brief-time"
          type="time"
          value={settings.brief_time}
          className="h-8 w-28 text-aux"
          onCommit={(next) => commitTime('brief_time', next)}
        />
      </Row>

      <Row
        label={t('settings.proactive.interval.label')}
        helper={t('settings.proactive.interval.helper')}
      >
        <Select
          value={String(settings.check_in_interval_min)}
          onValueChange={(value) => apply({ check_in_interval_min: Number(value) })}
        >
          <SelectTrigger className="w-[140px]" aria-label={t('settings.proactive.interval.label')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CHECK_IN_INTERVALS.map((minutes) => (
              <SelectItem key={minutes} value={String(minutes)}>
                {t('settings.proactive.interval.option', { count: minutes })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>

      <Row
        label={t('settings.proactive.timezone.label')}
        helper={
          settings.timezone === null
            ? t('settings.proactive.timezone.followingSystem')
            : t('settings.proactive.timezone.custom')
        }
      >
        <div className="flex items-center gap-2">
          {effectiveTimezone !== null && effectiveTimezone !== undefined && (
            <code
              data-testid="proactive-timezone-effective"
              className="font-mono text-micro text-ink-fg-2"
            >
              {effectiveTimezone}
            </code>
          )}
          <CommitInput
            type="text"
            aria-label={t('settings.proactive.timezone.input')}
            placeholder={t('settings.proactive.timezone.placeholder')}
            value={settings.timezone ?? ''}
            className="h-8 w-44 text-aux"
            onCommit={(next) =>
              next.trim() === ''
                ? reject('settings.proactive.timezone.invalid')
                : isKnownTimezone(next.trim())
                  ? apply({ timezone: next.trim() })
                  : reject('settings.proactive.timezone.unknown')
            }
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={settings.timezone === null}
            onClick={() => apply({ timezone: null })}
          >
            {t('settings.proactive.timezone.useSystem')}
          </Button>
        </div>
      </Row>

      <AmbientSettingsBlock settings={settings} onChange={apply} />

      <StatusLine model={settings.triage_model} view={statusView} />
    </FailureRevision.Provider>
  )
}

function TriageModelSelect({
  value,
  onChange
}: {
  value: string
  onChange: (model: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const { models: enabledModels } = useEnabledModels()
  const providerRegistryEnabled = useProviderRegistryEnabled()
  const { providers } = useLlmProviders(providerRegistryEnabled)
  const base = enabledModels.length > 0 ? enabledModels : FALLBACK_MODELS
  const withDefault = base.includes(DEFAULT_TRIAGE_MODEL) ? base : [DEFAULT_TRIAGE_MODEL, ...base]
  const options = withDefault.includes(value) ? withDefault : [...withDefault, value]
  const label = t('settings.proactive.model.label')
  return providerRegistryEnabled ? (
    <ModelSelect
      value={value}
      onValueChange={onChange}
      models={options}
      providers={providers}
      ariaLabel={label}
    />
  ) : (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-[200px]" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((id) => (
          <SelectItem key={id} value={id}>
            {id}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** 今天的主动状态：花费、是否被拦、排队、模型、最近一次分诊、已发通知 */
function StatusLine({
  model,
  view
}: {
  model: string
  view: QueryView<ProactiveStatusData>
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="px-[var(--settings-tile-px,1rem)] py-3" data-testid="proactive-status">
      <QueryBoundary
        view={view}
        errorTitle={t('settings.proactive.status.loadFailed')}
        empty={null}
      >
        {(status) => {
          const { budget, triage, notifications } = status
          return (
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-aux text-ink-fg-2">
              <span>
                {t(
                  budget.fallback_charged_calls > 0
                    ? 'settings.proactive.status.spentEstimated'
                    : 'settings.proactive.status.spent',
                  { spent: formatUsd(budget.spent_usd), limit: formatUsd(budget.limit_usd) }
                )}
              </span>
              {budget.blocked && <span>{t('settings.proactive.status.blocked')}</span>}
              <span>{t('settings.proactive.status.queued', { count: triage.queued })}</span>
              <span>
                {t('settings.proactive.status.model')}{' '}
                <code className="font-mono text-micro">{model}</code>
              </span>
              <span>
                {triage.last_status === null
                  ? t('settings.proactive.status.noTriage')
                  : t('settings.proactive.status.last', {
                      result: t(`settings.proactive.status.result.${triage.last_status}`)
                    })}
                {triage.last_error_code !== null && (
                  <>
                    {' '}
                    <code className="font-mono text-micro">{triage.last_error_code}</code>
                  </>
                )}
              </span>
              <span>
                {t('settings.proactive.status.notifications', {
                  sent: notifications.sent,
                  limit: notifications.limit
                })}
              </span>
            </p>
          )
        }}
      </QueryBoundary>
    </div>
  )
}
