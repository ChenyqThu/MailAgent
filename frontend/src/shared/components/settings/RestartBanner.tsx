// 改完设置后提示「需要重启」的横幅，挂在设置页顶部的固定区里（SettingsShell）。
//
//   1. 写 .env 成功 → settleEnvWrite → markRestartRequired(changedKeys)
//   2. 点「立即重启」→ restartBackendServices：重启、确认恢复运行，成功后清空
//   3. 点「稍后提醒」→ 收成一行，待生效的改动留着；导轨圆点和 ⌘K 命令也还在
//
// pm2 找不到、退出码非零、超时 → 提示里给出可以直接粘贴到终端的命令。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Loader2, X } from 'lucide-react'

import { Button } from '@shared/components/ui/button'
import { useMailApi } from '@shared/hooks/useMailApi'
import { cn } from '@shared/lib/cn'
import { restartBackendServices, useRestartStore } from '@shared/state/restart'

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

  // First three keys go into the banner text; "+ N more" carries the
  // tail count to keep the banner one-line on a normal-width window.
  const previewKeys = changedKeys.slice(0, 3)
  const remaining = changedKeys.length - previewKeys.length

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'relative flex items-center gap-3 border-t border-ink-border-soft bg-ink-3/40',
        'px-[var(--settings-content-px,2.5rem)]',
        collapsed ? 'py-1' : 'py-3'
      )}
    >
      <span aria-hidden="true" className="absolute inset-y-0 left-0 w-1 bg-coral/100" />
      <AlertTriangle className="size-4 shrink-0 text-coral" aria-hidden="true" />
      {collapsed ? (
        <button
          type="button"
          aria-expanded={false}
          onClick={() => toggle(false)}
          className="min-w-0 flex-1 truncate rounded text-left text-aux text-ink-fg-1 hover:text-ink-fg"
        >
          {t('settings.restart.collapsed', { count: changedKeys.length })}
        </button>
      ) : (
        <div className="flex-1 min-w-0 text-aux text-ink-fg-1">
          <span className="font-medium text-ink-fg">
            {t('settings.restart.required', { defaultValue: '需要重启 mail-sync' })}
          </span>
          {previewKeys.length > 0 ? (
            <>
              <span className="mx-2 text-ink-fg-3">·</span>
              <span className="font-mono text-meta text-ink-fg-2">
                {previewKeys.join(', ')}
                {remaining > 0
                  ? t('settings.restart.moreKeys', {
                      defaultValue: ` 等 ${remaining} 项`,
                      count: remaining
                    })
                  : null}
              </span>
            </>
          ) : null}
        </div>
      )}
      <Button
        ref={ctaRef}
        size="sm"
        onClick={() => void restartBackendServices(api, t)}
        disabled={restarting}
        // Button default variant 用 `text-accent-fg`, dark theme 下解析为
        // near-black (15 16 21), 在 coral 背景上视觉读起来"深字深底".
        // 这里强制 `text-white` 让 CTA 字色固定为浅色, 跨主题都对比强.
        className="shrink-0 text-white"
      >
        {restarting ? (
          <>
            <Loader2 className="size-3 animate-spin" />
            {t('settings.restart.restarting', { defaultValue: '重启中…' })}
          </>
        ) : (
          t('settings.restart.cta', { defaultValue: '立即重启' })
        )}
      </Button>
      {collapsed ? null : (
        <button
          type="button"
          onClick={() => toggle(true)}
          disabled={restarting}
          title={t('settings.restart.dismiss')}
          aria-label={t('settings.restart.dismiss')}
          className={cn(
            'shrink-0 inline-flex h-7 w-7 items-center justify-center rounded-md',
            'text-ink-fg-2 hover:bg-ink-3 hover:text-ink-fg',
            'transition-colors duration-fast ease-standard',
            'disabled:opacity-40 disabled:pointer-events-none'
          )}
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  )
}
