// 「发出前等待」：`rule_send_window_seconds`，30 到 300 秒、按 10 秒一档。
// 做法同「助手主动」一节：只发被改的一项、乐观更新、失败回滚、前端先拦不合范围的值。

import * as React from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  getProactiveSettings,
  updateProactiveSettings,
  type ProactiveSettingsDto
} from '@shared/api/assistant'
import { Input } from '@shared/components/ui/input'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'

import { InfoTip } from '../parts/InfoTip'

const MIN_SECONDS = 30
const MAX_SECONDS = 300
const STEP_SECONDS = 10
const STALE_MS = 30_000

export function SendWindowBlock(): React.ReactElement | null {
  const { t } = useTranslation()
  const client = useQueryClient()
  const query = useQuery({
    queryKey: qk.assistant.settings(),
    queryFn: getProactiveSettings,
    staleTime: STALE_MS
  })
  const [problem, setProblem] = React.useState<string | null>(null)
  // 保存失败后输入框无论值有没有变都重新挂载，里面敲的内容才会被清掉
  const [failures, setFailures] = React.useState(0)

  const save = useMutation({
    mutationFn: (seconds: number) => updateProactiveSettings({ rule_send_window_seconds: seconds }),
    onMutate: async (seconds) => {
      await client.cancelQueries({ queryKey: qk.assistant.settings() })
      const prev = client.getQueryData<ProactiveSettingsDto>(qk.assistant.settings())
      client.setQueryData<ProactiveSettingsDto>(qk.assistant.settings(), (cur) =>
        cur ? { ...cur, rule_send_window_seconds: seconds } : cur
      )
      return { prev }
    },
    onError: (error, _seconds, context) => {
      setFailures((n) => n + 1)
      if (context?.prev) client.setQueryData(qk.assistant.settings(), context.prev)
      if (asWriteError(error).code === 'E_INVALID_ARG')
        setProblem(t('settings.standingRules.window.rejected'))
      else toastFailure({ title: t('settings.standingRules.window.saveFailed'), error, t })
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: qk.assistant.settings() })
    }
  })

  const value = query.data?.rule_send_window_seconds
  const body =
    value === undefined ? (
      query.isPending ? null : query.isError ? (
        <p role="alert" className="text-aux text-warn">
          {t('settings.standingRules.window.loadFailed')}
        </p>
      ) : null
    ) : (
      <span className="flex items-center gap-1.5">
        <Input
          key={`${value}:${failures}`}
          id="standing-rule-window"
          type="number"
          min={MIN_SECONDS}
          max={MAX_SECONDS}
          step={STEP_SECONDS}
          defaultValue={String(value)}
          aria-label={t('settings.standingRules.window.label')}
          aria-describedby="standing-rule-window-unit"
          className="w-28 tabular-nums"
          onBlur={(event) => {
            const text = event.currentTarget.value
            if (text === String(value)) return
            const next = Number(text)
            if (
              text.trim() === '' ||
              !Number.isInteger(next) ||
              next < MIN_SECONDS ||
              next > MAX_SECONDS ||
              next % STEP_SECONDS !== 0
            ) {
              setProblem(t('settings.standingRules.window.invalid'))
              event.currentTarget.value = String(value)
              return
            }
            setProblem(null)
            save.mutate(next)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
        />
        <span
          id="standing-rule-window-unit"
          className="text-aux text-ink-fg-2"
          data-testid="standing-rule-window-unit"
        >
          {t('settings.standingRules.window.unit')}
        </span>
      </span>
    )

  return (
    <div className="flex items-center gap-4 py-2.5" data-testid="standing-rule-window">
      <div className="min-w-0 flex-1">
        <div className="flex items-center text-ink-fg">
          <h3 className="text-body">{t('settings.standingRules.window.title')}</h3>
          <InfoTip
            about={t('settings.standingRules.window.title')}
            text={t('settings.standingRules.window.tip')}
          />
        </div>
        <p className="text-aux text-ink-fg-2">{t('settings.standingRules.window.helper')}</p>
        {problem !== null && (
          <p role="alert" className="text-aux text-warn" data-testid="standing-rule-window-problem">
            {problem}
          </p>
        )}
      </div>
      <div className="shrink-0">{body}</div>
    </div>
  )
}
