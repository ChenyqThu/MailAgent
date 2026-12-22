// 改完设置后提示「需要重启」的横幅，挂在设置页顶部的固定区里（SettingsShell）。
//
//   1. 写 .env 成功 → settleEnvWrite → markRestartRequired(changedKeys)
//   2. 点「立即重启」→ restartBackendServices：重启、确认恢复运行，成功后清空
//   3. 点「稍后提醒」→ 收成一行，待生效的改动留着；导轨圆点和 ⌘K 命令也还在
//
// pm2 找不到、退出码非零、超时 → 提示里给出可以直接粘贴到终端的命令。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { RefreshCwIcon, X } from '@shared/components/icons'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Button } from '@shared/components/ui/button'
import { useMailApi } from '@shared/hooks/useMailApi'
import { cn } from '@shared/lib/cn'
import { restartBackendServices, useRestartStore } from '@shared/state/restart'

import { restartLabels } from './envKeyLabels'

export function RestartBanner(): React.ReactElement | null {
  const { t } = useTranslation()
  const required = useRestartStore((s) => s.required)
  const changedKeys = useRestartStore((s) => s.changedKeys)
  const restarting = useRestartStore((s) => s.restarting)
  const collapsed = useRestartStore((s) => s.collapsed)
  const setCollapsed = useRestartStore((s) => s.setCollapsed)
  const api = useMailApi()
  const ctaRef = React.useRef<HTMLButtonElement>(null)

  // 收起和展开的按钮点完就消失，把焦点交给一直在的「立即重启」。
  function toggle(next: boolean): void {
    setCollapsed(next)
    ctaRef.current?.focus()
  }

  if (!required) return null

  // 只列前三项，其余给出数量，正常宽度的窗口里保持一行。
  const labels = restartLabels(changedKeys, t)
  const preview = labels.slice(0, 3)
  const remaining = labels.length - preview.length

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'flex items-center gap-2.5 rounded-[var(--r-card)] bg-[var(--surface-card)] pl-4 pr-2',
        collapsed ? 'py-1' : 'py-2'
      )}
    >
      <RefreshCwIcon size={16} active={false} className="shrink-0 text-ink-fg-2" />
      {collapsed ? (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={false}
          onClick={() => toggle(false)}
          className="-ml-1.5 min-w-0 flex-1 justify-start px-1.5 font-normal"
        >
          <span className="min-w-0 truncate">
            {t('settings.restart.collapsed', { count: labels.length })}
          </span>
        </Button>
      ) : (
        <div className="min-w-0 flex-1 text-aux">
          <div className="text-ink-fg">{t('settings.restart.required')}</div>
          <div className="text-ink-fg-2">
            {preview.join(t('settings.restart.separator'))}
            {remaining > 0 ? t('settings.restart.moreKeys', { count: remaining }) : null}
          </div>
        </div>
      )}
      <Button
        ref={ctaRef}
        variant="secondary"
        size="sm"
        onClick={() => void restartBackendServices(api, t)}
        pending={restarting}
        pendingLabel={t('settings.restart.restarting')}
        className="shrink-0"
      >
        {t('settings.restart.cta')}
      </Button>
      {collapsed ? null : (
        <HoverTip asChild text={t('settings.restart.dismiss')}>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => toggle(true)}
            disabled={restarting}
            aria-label={t('settings.restart.dismiss')}
            className="size-7 shrink-0 px-0 text-ink-fg-2"
          >
            <X aria-hidden />
          </Button>
        </HoverTip>
      )}
    </div>
  )
}
