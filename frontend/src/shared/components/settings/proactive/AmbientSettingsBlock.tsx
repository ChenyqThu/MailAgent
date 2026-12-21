// 设置 →「助手主动」末尾的环境表面三项：在场感知、补课门槛、全局快捷键（阶段 5 契约 3.9）。
//
// 保存走「助手主动」一节传下来的 onChange：每次只发被改的一项，乐观更新、失败回滚由那一节负责，
// 服务端原文不进界面。快捷键的登记状态来自主进程；网页版没有这个通道，只显示「仅桌面版」。

import * as React from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { ProactiveSettingsDto } from '@shared/api/assistant'
import { Switch } from '@shared/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'

import { Row } from '../parts/Row'

const CATCH_UP_OPTIONS = [15, 30, 60, 120, 240] as const

/** 与主进程登记的两个快捷键对应（electron/main/global_shortcuts.ts）；键位的显示写在文案里 */
const SHORTCUT_IDS = ['needsMe', 'quickAdd'] as const

type KeyState = 'ok' | 'failed' | 'off'
interface ShortcutStatus {
  enabled: boolean
  needsMe: KeyState
  quickAdd: KeyState
}

type IpcInvoke = (channel: string) => Promise<unknown>

/** 读主进程的快捷键登记状态；没有 Electron 通道（网页版）时返回 null */
async function readShortcutStatus(): Promise<ShortcutStatus | null> {
  const invoke = (window as unknown as { electron?: { ipcRenderer?: { invoke?: IpcInvoke } } })
    .electron?.ipcRenderer?.invoke
  if (typeof invoke !== 'function') return null
  return (await invoke('ambient:shortcut-status')) as ShortcutStatus
}

export function AmbientSettingsBlock({
  settings,
  onChange
}: {
  settings: ProactiveSettingsDto
  onChange: (patch: Partial<ProactiveSettingsDto>) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const options = CATCH_UP_OPTIONS.includes(
    settings.catch_up_after_min as (typeof CATCH_UP_OPTIONS)[number]
  )
    ? CATCH_UP_OPTIONS
    : [...CATCH_UP_OPTIONS, settings.catch_up_after_min]
  const optionText = (minutes: number): string =>
    minutes % 60 === 0
      ? t('assistant.ambient.catchUpAfter.hours', { count: minutes / 60 })
      : t('assistant.ambient.catchUpAfter.minutes', { count: minutes })

  // query-optional: 登记状态只是说明，读不出来就不写状态
  const statusQuery = useQuery({
    queryKey: [
      'assistant',
      'ambient',
      'shortcut-status',
      settings.global_shortcuts_enabled
    ] as const,
    queryFn: readShortcutStatus,
    staleTime: 0,
    retry: false
  })
  const status = statusQuery.data
  const keyState = (state: KeyState | undefined): string =>
    t(`assistant.ambient.shortcuts.state.${state ?? 'off'}`)

  return (
    <>
      <Row
        label={t('assistant.ambient.presence.label')}
        helper={t('assistant.ambient.presence.helper')}
      >
        <Switch
          checked={settings.presence_enabled}
          aria-label={t('assistant.ambient.presence.label')}
          onCheckedChange={(checked) => onChange({ presence_enabled: checked })}
        />
      </Row>

      <Row
        label={t('assistant.ambient.catchUpAfter.label')}
        helper={t('assistant.ambient.catchUpAfter.helper')}
      >
        <Select
          value={String(settings.catch_up_after_min)}
          onValueChange={(value) => onChange({ catch_up_after_min: Number(value) })}
        >
          <SelectTrigger
            className="w-[140px]"
            aria-label={t('assistant.ambient.catchUpAfter.label')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((minutes) => (
              <SelectItem key={minutes} value={String(minutes)}>
                {optionText(minutes)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>

      <Row
        label={t('assistant.ambient.shortcuts.label')}
        helper={
          <>
            <span className="block">{t('assistant.ambient.shortcuts.helper')}</span>
            {status === null ? (
              <span className="block" data-testid="ambient-shortcuts-desktop-only">
                {t('assistant.ambient.shortcuts.desktopOnly')}
              </span>
            ) : (
              status !== undefined && (
                <span className="block" data-testid="ambient-shortcuts-status">
                  {SHORTCUT_IDS.map((id) => (
                    <span key={id} className="block">
                      {t('assistant.ambient.shortcuts.line', {
                        label: t(`assistant.ambient.shortcuts.${id}`),
                        keys: t(`assistant.ambient.shortcuts.${id}Keys`),
                        state: keyState(status[id])
                      })}
                    </span>
                  ))}
                </span>
              )
            )}
          </>
        }
      >
        <Switch
          checked={settings.global_shortcuts_enabled}
          aria-label={t('assistant.ambient.shortcuts.label')}
          onCheckedChange={(checked) => onChange({ global_shortcuts_enabled: checked })}
        />
      </Row>
    </>
  )
}
