// 「通知」的三页：系统通知（权限与常驻）、分场景通知（渠道、防重复、邮件和会议的快捷动作、事项）、
// 飞书与告警。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { Section } from '../parts/Section'
import { Row } from '../parts/Row'
import { EnvField } from '../parts/EnvField'
import { SavedIndicator } from '../parts/SavedIndicator'
import { SettingSelect } from '../parts/SettingSelect'
import { useSaveStatus } from '../parts/saveStatus'
import { AI_TAB_ANCHOR_SCROLL_MT } from '../aiTabAnchors'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { Surface } from '@shared/components/ui/Surface'
import { Switch } from '@shared/components/ui/switch'
import { useAsyncView } from '@shared/hooks/useAsyncView'
import { cn } from '@shared/lib/cn'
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

/** 从属于某一场景的几项设置。 */
function SubRows({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <Surface padding="none" className="mb-2.5 divide-y divide-[var(--hairline)] px-3">
      {children}
    </Surface>
  )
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
    <SettingSelect
      ariaLabel={ariaLabel}
      value={value}
      onChange={onChange}
      options={DELIVERY_MODES.map((mode) => ({
        value: mode,
        label: t(`settings.notifications.channels.deliveryOptions.${mode}`)
      }))}
    />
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

/** 系统通知的授权状态。「系统通知」页显示它，「分场景通知」页在打开系统横幅时要用它决定要不要补一次授权。 */
function useNotificationPermission(): {
  sysView: ReturnType<typeof useAsyncView<NotificationSystemStatus>>
  sysStatus: NotificationSystemStatus | null
  refreshSystemStatus: () => void
  testingNotify: boolean
  handleRequestPermission: (silentIfAlreadyDelivered?: boolean) => Promise<void>
} {
  const { t } = useTranslation()
  const api = useMailApi()
  const [testingNotify, setTestingNotify] = React.useState(false)

  // 系统通知状态分三种说：读取中、没读到（可重新加载）、读到了。只有读到 supported=false 才说不支持。
  const sysView = useAsyncView<NotificationSystemStatus>(
    () => api.settings.systemNotificationStatus(),
    [api]
  )
  const sysStatus = 'data' in sysView ? sysView.data : null
  const refreshSystemStatus = sysView.reload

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

  return { sysView, sysStatus, refreshSystemStatus, testingNotify, handleRequestPermission }
}

export function NotificationsSystemPage(): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const { sysView, sysStatus, refreshSystemStatus, testingNotify, handleRequestPermission } =
    useNotificationPermission()

  const [settings, setSettings] = React.useState<PersistentSettings | null>(null)
  const [settingsFailed, setSettingsFailed] = React.useState(false)
  const [savingDesktop, setSavingDesktop] = React.useState<ReadonlySet<DesktopToggle>>(new Set())

  // 网页版能读桌面端的设置，但不能改。
  const isWeb = !caps.envWrite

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
    <Section
      id={SETTINGS_ANCHORS.notificationsDesktop}
      className={AI_TAB_ANCHOR_SCROLL_MT}
      helper={t('settings.notifications.desktop.helper')}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
        <div className="min-w-[240px] flex-1">
          <div className="text-body text-ink-fg">
            {t('settings.notifications.desktop.statusLabel')}
          </div>
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'text-aux',
                sysView.status === 'error' || authState === 'prompted'
                  ? 'text-warn'
                  : 'text-ink-fg-2'
              )}
            >
              {authStatusText}
            </span>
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
              variant="ghost"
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
        <div role="alert" className="flex items-center justify-between gap-3 py-2.5">
          <span className="text-aux text-fail">
            {t('settings.notifications.desktop.loadFailed')}
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={loadSettings}>
            {t('common.reload')}
          </Button>
        </div>
      )}

      <Row
        label={t('settings.notifications.desktop.trayLabel')}
        helper={t('settings.notifications.desktop.trayHelper')}
      >
        <Switch
          aria-label={t('settings.notifications.desktop.trayLabel')}
          checked={settings !== null && (settings.trayEnabled ?? true)}
          disabled={settings === null || isWeb || savingDesktop.has('trayEnabled')}
          onCheckedChange={(checked): void => {
            void toggleDesktop('trayEnabled', checked)
          }}
        />
      </Row>

      <Row
        label={t('settings.notifications.desktop.dockBadgeLabel')}
        helper={t('settings.notifications.desktop.dockBadgeHelper')}
      >
        <Switch
          aria-label={t('settings.notifications.desktop.dockBadgeLabel')}
          checked={settings !== null && (settings.dockBadgeEnabled ?? true)}
          disabled={settings === null || isWeb || savingDesktop.has('dockBadgeEnabled')}
          onCheckedChange={(checked): void => {
            void toggleDesktop('dockBadgeEnabled', checked)
          }}
        />
      </Row>
    </Section>
  )
}

export function NotificationsScenariosPage(): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const { mattersEnabled } = useMatterFlags()
  const notifyLevel = useNotifyLevel(mattersEnabled)
  const setNotifyLevel = useSetNotifyLevel()
  const [notifyLevelStatus, setNotifyLevelStatus] = useSaveStatus()
  const { sysStatus, handleRequestPermission } = useNotificationPermission()
  const isWeb = !caps.envWrite

  const prefsQuery = useNotificationPreferences()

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

  return (
    <>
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
            <Row
              label={t('settings.notifications.matters.level')}
              htmlFor="matter-notify-level"
              status={<SavedIndicator status={notifyLevelStatus} />}
            >
              <SettingSelect<MatterNotifyLevel>
                id="matter-notify-level"
                ariaLabel={t('settings.notifications.matters.level')}
                value={
                  (setNotifyLevel.isPending ? setNotifyLevel.variables : undefined) ??
                  notifyLevel.data?.level ??
                  ''
                }
                disabled={notifyLevel.data === undefined}
                onChange={(next): void => {
                  setNotifyLevelStatus('saving')
                  // 连续改选时只有最后一次的回调会触发，状态跟着最后选的值走。
                  setNotifyLevel.mutate(next, {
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
                options={[
                  { value: 'high', label: t('settings.notifications.matters.high') },
                  { value: 'all', label: t('settings.notifications.matters.all') },
                  { value: 'off', label: t('settings.notifications.matters.off') }
                ]}
              />
            </Row>
          )}
        </Section>
      ) : null}
    </>
  )
}

export function NotificationsFeishuPage(): React.ReactElement {
  const { t } = useTranslation()
  return (
    <>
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
      <Row
        label={t('settings.notifications.channels.suppressFocusedLabel')}
        helper={t('settings.notifications.channels.suppressFocusedHelper')}
      >
        <Switch
          aria-label={t('settings.notifications.channels.suppressFocusedLabel')}
          checked={prefs.suppressBannerWhenFocused}
          onCheckedChange={(checked): void => patch({ suppressBannerWhenFocused: checked })}
        />
      </Row>
      <Row
        label={t('settings.notifications.channels.skipFeishuLabel')}
        helper={t('settings.notifications.channels.skipFeishuHelper')}
      >
        <Switch
          aria-label={t('settings.notifications.channels.skipFeishuLabel')}
          checked={prefs.skipBannerWhenFeishuSent}
          onCheckedChange={(checked): void => patch({ skipBannerWhenFeishuSent: checked })}
        />
      </Row>

      {/* 邮件通知 */}
      <div id={SETTINGS_ANCHORS.mailNotify} className={AI_TAB_ANCHOR_SCROLL_MT}>
        <Row
          label={t('settings.notifications.channels.mailTitle')}
          helper={t('settings.notifications.channels.mailHelper')}
        >
          <DeliverySelect
            ariaLabel={t('settings.notifications.channels.mailTitle')}
            value={prefs.mailDelivery}
            onChange={(next): void => patch({ mailDelivery: next })}
          />
        </Row>

        {prefs.mailDelivery !== 'off' && (
          <SubRows>
            {mailBannerActive && (
              <Row label={t('settings.notifications.channels.mailScopeLabel')}>
                <SettingSelect<MailNotificationScope>
                  ariaLabel={t('settings.notifications.channels.mailScopeLabel')}
                  value={prefs.mailScope}
                  onChange={(next): void => patch({ mailScope: next })}
                  options={[
                    {
                      value: 'urgent_and_important',
                      label: t('settings.notifications.channels.mailScopeUrgentAndImportant')
                    },
                    {
                      value: 'urgent_only',
                      label: t('settings.notifications.channels.mailScopeUrgentOnly')
                    }
                  ]}
                />
              </Row>
            )}

            <Row
              label={t('settings.notifications.channels.mailActionsLabel')}
              helper={t('settings.notifications.channels.mailActionsHelper')}
            >
              <Switch
                aria-label={t('settings.notifications.channels.mailActionsLabel')}
                checked={prefs.mailActionsEnabled}
                onCheckedChange={(checked): void => patch({ mailActionsEnabled: checked })}
              />
            </Row>
          </SubRows>
        )}
      </div>

      {/* 会议提醒与会前准备预设 */}
      <div id={SETTINGS_ANCHORS.meetingNotify} className={AI_TAB_ANCHOR_SCROLL_MT}>
        <Row
          label={t('settings.notifications.channels.meetingTitle')}
          helper={t('settings.notifications.channels.meetingHelper')}
        >
          <DeliverySelect
            ariaLabel={t('settings.notifications.channels.meetingTitle')}
            value={prefs.meetingDelivery}
            onChange={(next): void => patch({ meetingDelivery: next })}
          />
        </Row>

        {prefs.meetingDelivery !== 'off' && (
          <SubRows>
            <Row label={t('settings.notifications.channels.meetingLeadLabel')}>
              <SettingSelect
                ariaLabel={t('settings.notifications.channels.meetingLeadLabel')}
                value={String(prefs.meetingLeadMinutes)}
                onChange={(next): void =>
                  patch({ meetingLeadMinutes: Number.parseInt(next, 10) as 5 | 10 | 15 | 30 })
                }
                options={([5, 10, 15, 30] as const).map((mins) => ({
                  value: String(mins),
                  label: t('settings.notifications.channels.meetingLeadMinutes', { count: mins })
                }))}
              />
            </Row>

            <Row
              label={t('settings.notifications.channels.meetingActionsLabel')}
              helper={t('settings.notifications.channels.meetingActionsHelper')}
            >
              <Switch
                aria-label={t('settings.notifications.channels.meetingActionsLabel')}
                checked={prefs.meetingActionsEnabled}
                onCheckedChange={(checked): void => patch({ meetingActionsEnabled: checked })}
              />
            </Row>

            <div>
              <Row
                label={t('settings.notifications.channels.meetingPrepLabel')}
                helper={t('settings.notifications.channels.meetingPrepHelper')}
              >
                <Switch
                  aria-label={t('settings.notifications.channels.meetingPrepLabel')}
                  checked={prefs.meetingPrepEnabled}
                  onCheckedChange={(checked): void => patch({ meetingPrepEnabled: checked })}
                />
              </Row>

              {prefs.meetingPrepEnabled && (
                <div className="divide-y divide-[var(--hairline)] border-t border-[var(--hairline)] pl-4">
                  <Row label={t('settings.notifications.channels.meetingPrepModeLabel')}>
                    <SettingSelect<MeetingPrepPresetMode>
                      ariaLabel={t('settings.notifications.channels.meetingPrepModeLabel')}
                      value={prefs.meetingPrepMode}
                      onChange={(next): void => patch({ meetingPrepMode: next })}
                      options={[
                        {
                          value: 'on_demand',
                          label: t('settings.notifications.channels.meetingPrepOnDemand')
                        },
                        {
                          value: 'auto_before',
                          label: t('settings.notifications.channels.meetingPrepAutoBefore')
                        }
                      ]}
                    />
                  </Row>

                  {prefs.meetingPrepMode === 'auto_before' && (
                    <Row label={t('settings.notifications.channels.meetingPrepLeadLabel')}>
                      <SettingSelect
                        ariaLabel={t('settings.notifications.channels.meetingPrepLeadLabel')}
                        value={String(prefs.meetingPrepLeadMinutes)}
                        onChange={(next): void =>
                          patch({
                            meetingPrepLeadMinutes: Number.parseInt(next, 10) as 15 | 30 | 60 | 120
                          })
                        }
                        options={([15, 30, 60, 120] as const).map((mins) => ({
                          value: String(mins),
                          label: t('settings.notifications.channels.meetingLeadMinutes', {
                            count: mins
                          })
                        }))}
                      />
                    </Row>
                  )}
                </div>
              )}
            </div>
          </SubRows>
        )}
      </div>

      {/* 后台任务与系统告警 */}
      <div>
        <div className="py-2.5">
          <div className="text-body text-ink-fg">
            {t('settings.notifications.channels.backgroundTitle')}
          </div>
          <div className="text-aux text-ink-fg-2">
            {t('settings.notifications.channels.backgroundHelper')}
          </div>
        </div>
        <SubRows>
          <Row label={t('settings.notifications.channels.agentResultsLabel')}>
            <DeliverySelect
              ariaLabel={t('settings.notifications.channels.agentResultsLabel')}
              value={prefs.agentResultsDelivery}
              onChange={(next): void => patch({ agentResultsDelivery: next })}
            />
          </Row>
          <Row label={t('settings.notifications.channels.systemAlertsLabel')}>
            <DeliverySelect
              ariaLabel={t('settings.notifications.channels.systemAlertsLabel')}
              value={prefs.systemAlertsDelivery}
              onChange={(next): void => patch({ systemAlertsDelivery: next })}
            />
          </Row>
        </SubRows>
      </div>
    </>
  )
}
