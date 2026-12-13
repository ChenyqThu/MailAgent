// Sprint 18 §PR D + Selectable Notification Channels & Action Items
// macOS 系统权限与常驻 + 分场景通知渠道与防重复 + 邮件/会议快捷动作 + 会前准备预设 + 飞书与事项通知。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { PageHeader } from '../parts/PageHeader'
import { Section } from '../parts/Section'
import { EnvField } from '../parts/EnvField'
import { SavedIndicator } from '../parts/SavedIndicator'
import { useSaveStatus } from '../parts/saveStatus'
import { settingsTabLabelKey } from '../settingsTabMeta'
import { AI_TAB_ANCHOR_SCROLL_MT } from '../aiTabAnchors'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { Switch } from '@shared/components/ui/switch'
import { useAsyncView } from '@shared/hooks/useAsyncView'
import { useMailApi } from '@shared/hooks/useMailApi'
import { caps } from '@shared/lib/caps'
import { useMatterFlags, useNotifyLevel, useSetNotifyLevel } from '@shared/components/matters/hooks'
import {
  useNotificationPreferences,
  useUpdateNotificationPreferences
} from '@shared/components/notifications/hooks'
import type { MatterNotifyLevel } from '@shared/api/types/matter'
import type {
  MacNotificationAuthState,
  NotificationSystemStatus,
  PersistentSettings
} from '@shared/api/types'
import type {
  MailNotificationScope,
  MeetingPrepPresetMode,
  NotificationPreferences,
  ScenarioDeliveryMode
} from '@shared/api/types/notifications'
import { toastError, toastSuccess } from '@shared/state/toast'
import { toastFailure } from '@shared/lib/toastFailure'

/** 与后台 notify/alert.py 的级别一致；没设置时后台按前三项生效。 */
const ALERT_LEVELS = ['critical', 'error', 'warning', 'info'] as const
const ALERT_LEVELS_DEFAULT: readonly string[] = ['critical', 'error', 'warning']

const DELIVERY_MODES: readonly ScenarioDeliveryMode[] = [
  'both',
  'system_only',
  'center_only',
  'off'
]

type DesktopToggle = 'trayEnabled' | 'dockBadgeEnabled'

function authStatusDotClass(
  supported: boolean | null,
  authState: MacNotificationAuthState
): string {
  if (supported !== true) return 'bg-ink-fg-3'
  if (authState === 'delivered') return 'bg-ok'
  if (authState === 'prompted') return 'bg-warn'
  return 'bg-info'
}

function DeliverySelect({
  ariaLabel,
  value,
  onChange
}: {
  ariaLabel: string
  value: ScenarioDeliveryMode
  onChange: (next: ScenarioDeliveryMode) => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <select
      aria-label={ariaLabel}
      value={value}
      onChange={(event): void => onChange(event.target.value as ScenarioDeliveryMode)}
      className="rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2.5 py-1.5 text-aux text-ink-fg"
    >
      {DELIVERY_MODES.map((mode) => (
        <option key={mode} value={mode}>
          {t(`settings.notifications.channels.deliveryOptions.${mode}`)}
        </option>
      ))}
    </select>
  )
}

/** 保存后的通知设置换算成桌面端的离线兜底配置（前台抑制、分类通道）；没有要同步的就返回 null。 */
function desktopMirrorOf(
  saved: NotificationPreferences,
  patch: Partial<NotificationPreferences>
): Partial<PersistentSettings> | null {
  const mirror: Partial<PersistentSettings> = {}
  if ('suppressBannerWhenFocused' in patch) {
    mirror.suppressBannerWhenFocused = saved.suppressBannerWhenFocused
  }
  if (
    'mailDelivery' in patch ||
    'meetingDelivery' in patch ||
    'agentResultsDelivery' in patch ||
    'systemAlertsDelivery' in patch
  ) {
    const actionWantsBanner =
      saved.mailDelivery === 'both' ||
      saved.mailDelivery === 'system_only' ||
      saved.meetingDelivery === 'both' ||
      saved.meetingDelivery === 'system_only'
    const actionAllOff = saved.mailDelivery === 'off' && saved.meetingDelivery === 'off'
    mirror.notificationChannelPrefs = {
      action_required: actionAllOff ? 'off' : actionWantsBanner ? 'both' : 'center_only',
      reviews: saved.mailDelivery,
      results: saved.agentResultsDelivery,
      system: saved.systemAlertsDelivery
    }
  }
  return Object.keys(mirror).length > 0 ? mirror : null
}

export function NotificationsTab(): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const { mattersEnabled } = useMatterFlags()
  const notifyLevel = useNotifyLevel(mattersEnabled)
  const setNotifyLevel = useSetNotifyLevel()
  const [notifyLevelStatus, setNotifyLevelStatus] = useSaveStatus()

  const [settings, setSettings] = React.useState<PersistentSettings | null>(null)
  const [settingsFailed, setSettingsFailed] = React.useState(false)
  const [savingDesktop, setSavingDesktop] = React.useState<ReadonlySet<DesktopToggle>>(new Set())
  const [testingNotify, setTestingNotify] = React.useState(false)

  // 网页版能读桌面端的设置，但不能改。
  const isWeb = !caps.envWrite

  const prefsQuery = useNotificationPreferences()

  // 系统通知状态分三种说：读取中、没读到（可重新加载）、读到了。只有读到 supported=false 才说不支持。
  const sysView = useAsyncView<NotificationSystemStatus>(
    () => api.settings.systemNotificationStatus(),
    [api]
  )
  const sysStatus = 'data' in sysView ? sysView.data : null
  const refreshSystemStatus = sysView.reload

  const loadSettings = React.useCallback((): void => {
    api.settings.get().then(
      (res): void => {
        setSettings(res)
        setSettingsFailed(false)
      },
      (): void => setSettingsFailed(true)
    )
  }, [api])

  React.useEffect((): void => {
    loadSettings()
  }, [loadSettings])

  async function toggleDesktop(key: DesktopToggle, checked: boolean): Promise<void> {
    const setValue = (value: boolean | undefined): void =>
      setSettings((current) => current && { ...current, [key]: value })
    const previous = settings?.[key]
    setValue(checked)
    setSavingDesktop((keys) => new Set(keys).add(key))
    try {
      const next = await api.settings.set({ [key]: checked })
      setValue(next[key])
    } catch (error) {
      setValue(previous)
      toastFailure({ title: t('settings.notifications.desktop.saveFailed'), error, t })
    } finally {
      setSavingDesktop((keys) => new Set([...keys].filter((other) => other !== key)))
    }
  }

  const handleRequestPermission = React.useCallback(
    async (silentIfAlreadyDelivered = false): Promise<void> => {
      setTestingNotify(true)
      try {
        const res = await api.settings.requestNotificationPermission()
        refreshSystemStatus()
        if (res.ok) {
          if (res.shown) {
            toastSuccess(t('settings.notifications.desktop.testOk'))
          } else if (!silentIfAlreadyDelivered) {
            toastSuccess(t('settings.notifications.desktop.testPrompted'))
          }
        } else {
          toastFailure({
            title: t('settings.notifications.desktop.testFailed'),
            error: new Error(res.detail),
            t
          })
        }
      } catch (err) {
        toastFailure({ title: t('settings.notifications.desktop.testFailed'), error: err, t })
      } finally {
        setTestingNotify(false)
      }
    },
    [api, refreshSystemStatus, t]
  )

  const handleOpenSystemSettings = async (): Promise<void> => {
    try {
      const res = await api.settings.openNotificationSystemSettings()
      if (!res.ok) {
        toastError(t('settings.notifications.desktop.openSettingsFailed'))
      }
    } catch (err) {
      toastFailure({
        title: t('settings.notifications.desktop.openSettingsFailed'),
        error: err,
        t
      })
    }
  }

  const updatePrefs = useUpdateNotificationPreferences({
    mirror: isWeb
      ? undefined
      : async (saved, patch) => {
          const mirror = desktopMirrorOf(saved, patch)
          if (mirror !== null) await api.settings.set(mirror)
        },
    onSuccess: (patch) => {
      const enabledSystemBanner = [
        patch.mailDelivery,
        patch.meetingDelivery,
        patch.agentResultsDelivery,
        patch.systemAlertsDelivery
      ].some((mode) => mode === 'both' || mode === 'system_only')
      if (
        enabledSystemBanner &&
        sysStatus?.supported &&
        (sysStatus.authState ?? 'unknown') === 'unknown'
      ) {
        void handleRequestPermission(true)
      }
    }
  })

  const supported = sysStatus === null ? null : sysStatus.supported
  const authState: MacNotificationAuthState =
    supported === false ? 'unsupported' : (sysStatus?.authState ?? 'unknown')

  const authStatusText =
    sysView.status === 'pending'
      ? t('settings.notifications.desktop.statusLoading')
      : sysView.status === 'error'
        ? t('settings.notifications.desktop.statusLoadFailed')
        : authState === 'unsupported'
          ? t('settings.notifications.desktop.unsupported')
          : authState === 'delivered'
            ? t('settings.notifications.desktop.authDelivered')
            : authState === 'prompted'
              ? t('settings.notifications.desktop.authPrompted')
              : t('settings.notifications.desktop.authUnknown')

  const isDarwin = (sysStatus?.platform ?? 'darwin') === 'darwin'

  return (
    <>
      <PageHeader
        eyebrow={t('settings.notifications.page.eyebrow')}
        title={t(settingsTabLabelKey('notifications'))}
        description={t('settings.notifications.page.intro')}
      />

      {/* 1. macOS 系统通知权限与常驻 */}
      <Section
        id={SETTINGS_ANCHORS.notificationsDesktop}
        className={AI_TAB_ANCHOR_SCROLL_MT}
        title={t('settings.notifications.desktop.title')}
        helper={t('settings.notifications.desktop.helper')}
      >
        <div className="flex flex-wrap items-start justify-between gap-3 py-1">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="text-body font-medium text-ink-fg">
              {t('settings.notifications.desktop.statusLabel')}
            </div>
            <div className="flex items-center gap-2 text-aux text-ink-fg-1">
              <span
                aria-hidden="true"
                className={`size-2 shrink-0 rounded-full ${authStatusDotClass(
                  supported,
                  authState
                )}`}
              />
              <span>{authStatusText}</span>
              {sysView.status === 'error' ? (
                <Button type="button" variant="ghost" size="sm" onClick={refreshSystemStatus}>
                  {t('common.reload')}
                </Button>
              ) : null}
            </div>
            {isDarwin && sysStatus?.supported !== false && (
              <div className="text-aux text-ink-fg-2">
                {t('settings.notifications.desktop.alertStyleHint')}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={testingNotify || sysStatus?.supported === false}
              onClick={(): void => {
                void handleRequestPermission(false)
              }}
            >
              {t('settings.notifications.desktop.requestPermBtn')}
            </Button>
            {isDarwin && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={(): void => {
                  void handleOpenSystemSettings()
                }}
              >
                {t('settings.notifications.desktop.openSystemSettingsBtn')}
              </Button>
            )}
          </div>
        </div>

        {settingsFailed && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 border-t border-ink-border-soft pt-3"
          >
            <span className="text-aux text-fail">
              {t('settings.notifications.desktop.loadFailed')}
            </span>
            <Button type="button" variant="ghost" size="sm" onClick={loadSettings}>
              {t('common.reload')}
            </Button>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 border-t border-ink-border-soft pt-3">
          <div className="min-w-0 flex-1">
            <div className="text-body font-medium text-ink-fg">
              {t('settings.notifications.desktop.trayLabel')}
            </div>
            <div className="text-aux text-ink-fg-2">
              {t('settings.notifications.desktop.trayHelper')}
            </div>
          </div>
          <Switch
            aria-label={t('settings.notifications.desktop.trayLabel')}
            checked={settings !== null && (settings.trayEnabled ?? true)}
            disabled={settings === null || isWeb || savingDesktop.has('trayEnabled')}
            onCheckedChange={(checked): void => {
              void toggleDesktop('trayEnabled', checked)
            }}
          />
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-ink-border-soft pt-3">
          <div className="min-w-0 flex-1">
            <div className="text-body font-medium text-ink-fg">
              {t('settings.notifications.desktop.dockBadgeLabel')}
            </div>
            <div className="text-aux text-ink-fg-2">
              {t('settings.notifications.desktop.dockBadgeHelper')}
            </div>
          </div>
          <Switch
            aria-label={t('settings.notifications.desktop.dockBadgeLabel')}
            checked={settings !== null && (settings.dockBadgeEnabled ?? true)}
            disabled={settings === null || isWeb || savingDesktop.has('dockBadgeEnabled')}
            onCheckedChange={(checked): void => {
              void toggleDesktop('dockBadgeEnabled', checked)
            }}
          />
        </div>
      </Section>

      {/* 2. 分场景通知渠道与防重复 */}
      <Section
        title={t('settings.notifications.channels.title')}
        helper={t('settings.notifications.channels.helper')}
      >
        {prefsQuery.data !== undefined ? (
          <ScenarioChannels
            prefs={prefsQuery.data}
            onPatch={(patch, previous) => updatePrefs.mutate({ patch, previous })}
          />
        ) : prefsQuery.isError ? (
          <QueryErrorState
            title={t('settings.notifications.loadFailed')}
            error={prefsQuery.error}
            retryLabel={t('common.reload')}
            onRetry={(): void => void prefsQuery.refetch()}
          />
        ) : (
          <Skeleton className="py-2" rows={6} />
        )}
      </Section>

      <Section
        title={t('settings.notifications.feishu.title')}
        helper={t('settings.notifications.feishu.helper')}
      >
        <EnvField
          envKey="FEISHU_NOTIFY_ENABLED"
          control="toggle"
          label={t('settings.notifications.feishu.enabled.label')}
          helper={t('settings.notifications.feishu.enabled.helper')}
        />
        <EnvField
          envKey="FEISHU_APP_ID"
          control="text"
          label={t('settings.notifications.feishu.appId.label')}
          helper={t('settings.notifications.feishu.appId.helper')}
        />
        <EnvField
          envKey="FEISHU_APP_SECRET"
          control="password"
          label={t('settings.notifications.feishu.appSecret.label')}
          helper={t('settings.notifications.feishu.appSecret.helper')}
        />
        <EnvField
          envKey="FEISHU_CHAT_ID"
          control="text"
          label={t('settings.notifications.feishu.chatId.label')}
          helper={t('settings.notifications.feishu.chatId.helper')}
        />
      </Section>

      {mattersEnabled ? (
        <Section
          title={t('settings.notifications.matters.title')}
          helper={t('settings.notifications.matters.helper')}
        >
          {notifyLevel.isError && notifyLevel.data === undefined ? (
            <QueryErrorState
              title={t('settings.notifications.loadFailed')}
              error={notifyLevel.error}
              retryLabel={t('common.reload')}
              onRetry={(): void => void notifyLevel.refetch()}
            />
          ) : (
            <div className="flex items-end gap-3">
              <label className="grid gap-2">
                <span className="text-body font-medium text-ink-fg">
                  {t('settings.notifications.matters.level')}
                </span>
                <select
                  value={
                    (setNotifyLevel.isPending ? setNotifyLevel.variables : undefined) ??
                    notifyLevel.data?.level ??
                    ''
                  }
                  disabled={notifyLevel.data === undefined}
                  onChange={(event): void => {
                    setNotifyLevelStatus('saving')
                    // 连续改选时只有最后一次的回调会触发，状态跟着最后选的值走。
                    setNotifyLevel.mutate(event.target.value as MatterNotifyLevel, {
                      onSuccess: () => setNotifyLevelStatus('saved'),
                      onError: (error) => {
                        setNotifyLevelStatus('failed')
                        toastFailure({
                          title: t('settings.notifications.matters.failed'),
                          error,
                          t
                        })
                      }
                    })
                  }}
                  className="max-w-sm rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-3 py-2 text-body"
                >
                  {notifyLevel.data === undefined && <option value="" />}
                  <option value="high">{t('settings.notifications.matters.high')}</option>
                  <option value="all">{t('settings.notifications.matters.all')}</option>
                  <option value="off">{t('settings.notifications.matters.off')}</option>
                </select>
              </label>
              <span className="pb-2">
                <SavedIndicator status={notifyLevelStatus} />
              </span>
            </div>
          )}
        </Section>
      ) : null}

      <Section
        title={t('settings.notifications.alert.title')}
        helper={t('settings.notifications.alert.helper')}
      >
        <EnvField
          envKey="ALERT_ENABLED"
          control="toggle"
          label={t('settings.notifications.alert.enabled.label')}
          helper={t('settings.notifications.alert.enabled.helper')}
        />
        <EnvField
          envKey="ALERT_FEISHU_WEBHOOK_URL"
          control="text"
          format="url"
          label={t('settings.notifications.alert.webhookUrl.label')}
          helper={t('settings.notifications.alert.webhookUrl.helper')}
        />
        <EnvField
          envKey="ALERT_FEISHU_WEBHOOK_SECRET"
          control="password"
          label={t('settings.notifications.alert.webhookSecret.label')}
          helper={t('settings.notifications.alert.webhookSecret.helper')}
        />
        <EnvField
          envKey="ALERT_LEVELS"
          control="multi-check"
          options={ALERT_LEVELS.map((level) => ({
            value: level,
            label: (
              <>
                <span className="block">
                  {t(`settings.notifications.alert.levels.options.${level}.label`)}
                </span>
                <span className="block text-ink-fg-2">
                  {t(`settings.notifications.alert.levels.options.${level}.helper`)}
                </span>
              </>
            )
          }))}
          defaultValues={ALERT_LEVELS_DEFAULT}
          label={t('settings.notifications.alert.levels.label')}
          helper={t('settings.notifications.alert.levels.helper')}
        />
      </Section>
    </>
  )
}

function ScenarioChannels({
  prefs,
  onPatch
}: {
  prefs: NotificationPreferences
  onPatch: (patch: Partial<NotificationPreferences>, previous: NotificationPreferences) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const mailBannerActive = prefs.mailDelivery === 'both' || prefs.mailDelivery === 'system_only'
  const patch = (change: Partial<NotificationPreferences>): void => onPatch(change, prefs)

  return (
    <>
      {/* 防重复打扰开关 */}
      <div className="space-y-3 py-1">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-body font-medium text-ink-fg">
              {t('settings.notifications.channels.suppressFocusedLabel')}
            </div>
            <div className="text-aux text-ink-fg-2">
              {t('settings.notifications.channels.suppressFocusedHelper')}
            </div>
          </div>
          <Switch
            aria-label={t('settings.notifications.channels.suppressFocusedLabel')}
            checked={prefs.suppressBannerWhenFocused}
            onCheckedChange={(checked): void => patch({ suppressBannerWhenFocused: checked })}
          />
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-ink-border-soft pt-3">
          <div className="min-w-0 flex-1">
            <div className="text-body font-medium text-ink-fg">
              {t('settings.notifications.channels.skipFeishuLabel')}
            </div>
            <div className="text-aux text-ink-fg-2">
              {t('settings.notifications.channels.skipFeishuHelper')}
            </div>
          </div>
          <Switch
            aria-label={t('settings.notifications.channels.skipFeishuLabel')}
            checked={prefs.skipBannerWhenFeishuSent}
            onCheckedChange={(checked): void => patch({ skipBannerWhenFeishuSent: checked })}
          />
        </div>
      </div>

      {/* 邮件通知 */}
      <div
        id={SETTINGS_ANCHORS.mailNotify}
        className={`space-y-3 border-t border-ink-border-soft pt-4 ${AI_TAB_ANCHOR_SCROLL_MT}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-body font-medium text-ink-fg">
              {t('settings.notifications.channels.mailTitle')}
            </div>
            <div className="text-aux text-ink-fg-2">
              {t('settings.notifications.channels.mailHelper')}
            </div>
          </div>
          <DeliverySelect
            ariaLabel={t('settings.notifications.channels.mailTitle')}
            value={prefs.mailDelivery}
            onChange={(next): void => patch({ mailDelivery: next })}
          />
        </div>

        {prefs.mailDelivery !== 'off' && (
          <div className="space-y-2.5 rounded-lg border border-ink-border-soft bg-ink-2/60 p-3">
            {mailBannerActive && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-aux text-ink-fg-1">
                  {t('settings.notifications.channels.mailScopeLabel')}
                </span>
                <select
                  aria-label={t('settings.notifications.channels.mailScopeLabel')}
                  value={prefs.mailScope}
                  onChange={(event): void =>
                    patch({
                      mailScope: event.target.value as MailNotificationScope
                    })
                  }
                  className="rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2.5 py-1.5 text-aux text-ink-fg"
                >
                  <option value="urgent_and_important">
                    {t('settings.notifications.channels.mailScopeUrgentAndImportant')}
                  </option>
                  <option value="urgent_only">
                    {t('settings.notifications.channels.mailScopeUrgentOnly')}
                  </option>
                </select>
              </div>
            )}

            <div
              className={`flex items-center justify-between gap-3 ${
                mailBannerActive ? 'border-t border-ink-border-soft pt-2.5' : ''
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="text-aux font-medium text-ink-fg">
                  {t('settings.notifications.channels.mailActionsLabel')}
                </div>
                <div className="text-aux text-ink-fg-2">
                  {t('settings.notifications.channels.mailActionsHelper')}
                </div>
              </div>
              <Switch
                aria-label={t('settings.notifications.channels.mailActionsLabel')}
                checked={prefs.mailActionsEnabled}
                onCheckedChange={(checked): void => patch({ mailActionsEnabled: checked })}
              />
            </div>
          </div>
        )}
      </div>

      {/* 会议提醒与会前准备预设 */}
      <div
        id={SETTINGS_ANCHORS.meetingNotify}
        className={`space-y-3 border-t border-ink-border-soft pt-4 ${AI_TAB_ANCHOR_SCROLL_MT}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-body font-medium text-ink-fg">
              {t('settings.notifications.channels.meetingTitle')}
            </div>
            <div className="text-aux text-ink-fg-2">
              {t('settings.notifications.channels.meetingHelper')}
            </div>
          </div>
          <DeliverySelect
            ariaLabel={t('settings.notifications.channels.meetingTitle')}
            value={prefs.meetingDelivery}
            onChange={(next): void => patch({ meetingDelivery: next })}
          />
        </div>

        {prefs.meetingDelivery !== 'off' && (
          <div className="space-y-2.5 rounded-lg border border-ink-border-soft bg-ink-2/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-aux text-ink-fg-1">
                {t('settings.notifications.channels.meetingLeadLabel')}
              </span>
              <select
                aria-label={t('settings.notifications.channels.meetingLeadLabel')}
                value={prefs.meetingLeadMinutes}
                onChange={(event): void =>
                  patch({
                    meetingLeadMinutes: Number.parseInt(event.target.value, 10) as 5 | 10 | 15 | 30
                  })
                }
                className="rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2.5 py-1.5 text-aux text-ink-fg"
              >
                {([5, 10, 15, 30] as const).map((mins) => (
                  <option key={mins} value={mins}>
                    {t('settings.notifications.channels.meetingLeadMinutes', { count: mins })}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-ink-border-soft pt-2.5">
              <div className="min-w-0 flex-1">
                <div className="text-aux font-medium text-ink-fg">
                  {t('settings.notifications.channels.meetingActionsLabel')}
                </div>
                <div className="text-aux text-ink-fg-2">
                  {t('settings.notifications.channels.meetingActionsHelper')}
                </div>
              </div>
              <Switch
                aria-label={t('settings.notifications.channels.meetingActionsLabel')}
                checked={prefs.meetingActionsEnabled}
                onCheckedChange={(checked): void => patch({ meetingActionsEnabled: checked })}
              />
            </div>

            <div className="space-y-2.5 border-t border-ink-border-soft pt-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-aux font-medium text-ink-fg">
                    {t('settings.notifications.channels.meetingPrepLabel')}
                  </div>
                  <div className="text-aux text-ink-fg-2">
                    {t('settings.notifications.channels.meetingPrepHelper')}
                  </div>
                </div>
                <Switch
                  aria-label={t('settings.notifications.channels.meetingPrepLabel')}
                  checked={prefs.meetingPrepEnabled}
                  onCheckedChange={(checked): void => patch({ meetingPrepEnabled: checked })}
                />
              </div>

              {prefs.meetingPrepEnabled && (
                <div className="space-y-2 rounded-md border border-ink-border-soft bg-ink-1/70 p-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-aux text-ink-fg-1">
                      {t('settings.notifications.channels.meetingPrepModeLabel')}
                    </span>
                    <select
                      aria-label={t('settings.notifications.channels.meetingPrepModeLabel')}
                      value={prefs.meetingPrepMode}
                      onChange={(event): void =>
                        patch({
                          meetingPrepMode: event.target.value as MeetingPrepPresetMode
                        })
                      }
                      className="rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2.5 py-1.5 text-aux text-ink-fg"
                    >
                      <option value="on_demand">
                        {t('settings.notifications.channels.meetingPrepOnDemand')}
                      </option>
                      <option value="auto_before">
                        {t('settings.notifications.channels.meetingPrepAutoBefore')}
                      </option>
                    </select>
                  </div>

                  {prefs.meetingPrepMode === 'auto_before' && (
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-border-soft pt-2">
                      <span className="text-aux text-ink-fg-1">
                        {t('settings.notifications.channels.meetingPrepLeadLabel')}
                      </span>
                      <select
                        aria-label={t('settings.notifications.channels.meetingPrepLeadLabel')}
                        value={prefs.meetingPrepLeadMinutes}
                        onChange={(event): void =>
                          patch({
                            meetingPrepLeadMinutes: Number.parseInt(event.target.value, 10) as
                              | 15
                              | 30
                              | 60
                              | 120
                          })
                        }
                        className="rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2.5 py-1.5 text-aux text-ink-fg"
                      >
                        {([15, 30, 60, 120] as const).map((mins) => (
                          <option key={mins} value={mins}>
                            {t('settings.notifications.channels.meetingLeadMinutes', {
                              count: mins
                            })}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 后台任务与系统告警 */}
      <div className="space-y-3 border-t border-ink-border-soft pt-4">
        <div>
          <div className="text-body font-medium text-ink-fg">
            {t('settings.notifications.channels.backgroundTitle')}
          </div>
          <div className="text-aux text-ink-fg-2">
            {t('settings.notifications.channels.backgroundHelper')}
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-ink-border-soft bg-ink-2/60 px-3 py-2">
            <span className="text-aux text-ink-fg">
              {t('settings.notifications.channels.agentResultsLabel')}
            </span>
            <DeliverySelect
              ariaLabel={t('settings.notifications.channels.agentResultsLabel')}
              value={prefs.agentResultsDelivery}
              onChange={(next): void => patch({ agentResultsDelivery: next })}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-ink-border-soft bg-ink-2/60 px-3 py-2">
            <span className="text-aux text-ink-fg">
              {t('settings.notifications.channels.systemAlertsLabel')}
            </span>
            <DeliverySelect
              ariaLabel={t('settings.notifications.channels.systemAlertsLabel')}
              value={prefs.systemAlertsDelivery}
              onChange={(next): void => patch({ systemAlertsDelivery: next })}
            />
          </div>
        </div>
      </div>
    </>
  )
}
