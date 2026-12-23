import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { getTeamsApi, getTeamsPreloadApi, unwrapTeamsIpcAction } from '@shared/api/teams'
import { authExpiryLabel } from '@shared/components/davmail/reauthUi'
import { Check, LoginIcon, LogoutIcon, Trash2, TriangleAlert } from '@shared/components/icons'
import { useTeamsIpcStatus, useTeamsStatus } from '@shared/components/teams/hooks'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { Switch } from '@shared/components/ui/switch'
import { cn } from '@shared/lib/cn'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

import { useSettingsDraft } from './parts/pageDraft'
import { Row } from './parts/Row'
import { Section } from './parts/Section'

export function TeamsSettingsSection(): React.ReactElement {
  const { t } = useTranslation()
  const api = getTeamsApi()
  const qc = useQueryClient()
  const preload = getTeamsPreloadApi()

  const ipcQ = useTeamsIpcStatus()
  // query-optional: 与 IPC 状态互补，读取失败时仍保留设置项渲染
  const statusQ = useTeamsStatus({ enabled: true })

  const ipc = ipcQ.data
  const status = statusQ.data

  const enabled = ipc?.enabled ?? status?.enabled ?? false
  const connected = ipc?.connected ?? status?.connected ?? false
  const hasSession = ipc?.hasSession ?? Boolean(status?.account)
  const authState = ipc?.authState ?? status?.authState ?? 'AUTH_REQUIRED'
  const syncPaused = ipc?.syncPaused ?? status?.syncPaused ?? false
  const circuitState = ipc?.circuitState ?? status?.circuitState ?? 'CLOSED'
  const autoMarkReadOnView = status?.autoMarkReadOnView ?? false
  const messageLayout = status?.messageLayout ?? 'split'
  const retentionDays = status?.retentionDays ?? null
  const legacyDirExists = ipc?.legacyDirExists ?? status?.legacyDirExists ?? false
  const account = ipc?.account ?? status?.account ?? null
  const authDaysLeft = ipc?.authDaysLeft ?? status?.authDaysLeft ?? null

  const [draftRetention, setDraftRetention] = useSettingsDraft<string | null>(
    'teams-retention',
    null
  )
  const displayedRetention =
    draftRetention !== null ? draftRetention : retentionDays !== null ? String(retentionDays) : ''

  const refreshAll = (): void => {
    void qc.invalidateQueries({ queryKey: qk.teams.all() })
  }

  const toggleEnabledM = useMutation({
    mutationFn: async (next: boolean) => {
      if (preload) {
        unwrapTeamsIpcAction(await preload.setEnabled(next))
      }
      const updated = await api.updateSettings({ enabled: next })
      if (updated.enabled && hasSession && typeof api.syncNow === 'function') {
        void api.syncNow().catch(() => undefined)
      }
      return updated
    },
    onSuccess: (res) => {
      toastSuccess(
        res.enabled
          ? t('settings.accounts.teams.enabledToast')
          : t('settings.accounts.teams.disabledToast')
      )
      refreshAll()
    },
    onError: (error) => {
      toastFailure({ title: t('settings.accounts.teams.updateFailed'), error, t })
    }
  })

  const loginM = useMutation({
    mutationFn: async () => {
      if (!preload) throw new Error(t('settings.accounts.teams.desktopOnly'))
      const res = unwrapTeamsIpcAction(await preload.login())
      await api.updateSettings({ enabled: true }).catch(() => undefined)
      if (typeof api.syncNow === 'function') {
        void api.syncNow().catch(() => undefined)
      }
      return res
    },
    onSuccess: () => {
      toastSuccess(t('settings.accounts.teams.signedInToast'))
      refreshAll()
    },
    onError: (error) => {
      toastFailure({ title: t('settings.accounts.teams.signInFailed'), error, t })
    }
  })

  const logoutM = useMutation({
    mutationFn: async () => {
      if (!preload) throw new Error(t('settings.accounts.teams.desktopOnly'))
      return unwrapTeamsIpcAction(await preload.logout())
    },
    onSuccess: () => {
      toastSuccess(t('settings.accounts.teams.disconnectedToast'))
      refreshAll()
    },
    onError: (error) => {
      toastFailure({ title: t('settings.accounts.teams.disconnectFailed'), error, t })
    }
  })

  const togglePauseM = useMutation({
    mutationFn: async (nextPaused: boolean) => {
      if (preload) {
        unwrapTeamsIpcAction(nextPaused ? await preload.pause() : await preload.resume())
      }
      return api.updateSettings({ syncPaused: nextPaused })
    },
    onSuccess: (res) => {
      toastSuccess(res.syncPaused ? t('teams.sync.pausedToast') : t('teams.sync.resumedToast'))
      refreshAll()
    },
    onError: (error) => {
      toastFailure({ title: t('teams.sync.toggleFailed'), error, t })
    }
  })

  const toggleAutoReadM = useMutation({
    mutationFn: (next: boolean) => api.updateSettings({ autoMarkReadOnView: next }),
    onSuccess: () => {
      toastSuccess(t('settings.accounts.teams.savedToast'))
      refreshAll()
    },
    onError: (error) => {
      toastFailure({ title: t('settings.accounts.teams.updateFailed'), error, t })
    }
  })

  const toggleMessageLayoutM = useMutation({
    mutationFn: (next: 'split' | 'left') => api.updateSettings({ messageLayout: next }),
    onSuccess: () => {
      toastSuccess(t('settings.accounts.teams.savedToast'))
      refreshAll()
    },
    onError: (error) => {
      toastFailure({ title: t('settings.accounts.teams.updateFailed'), error, t })
    }
  })

  const saveRetentionM = useMutation({
    mutationFn: (days: number | null) => api.updateSettings({ retentionDays: days }),
    onSuccess: () => {
      setDraftRetention(null)
      toastSuccess(t('settings.accounts.teams.savedToast'))
      refreshAll()
    },
    onError: (error) => {
      toastFailure({ title: t('settings.accounts.teams.updateFailed'), error, t })
    }
  })

  const cleanupLegacyM = useMutation({
    mutationFn: async () => {
      if (!preload) throw new Error(t('settings.accounts.teams.desktopOnly'))
      return unwrapTeamsIpcAction(await preload.cleanupLegacy())
    },
    onSuccess: (res) => {
      toastSuccess(
        res.removed
          ? t('settings.accounts.teams.legacyCleanedToast', { path: res.path })
          : t('settings.accounts.teams.legacyAlreadyGone')
      )
      refreshAll()
    },
    onError: (error) => {
      toastFailure({ title: t('settings.accounts.teams.legacyCleanFailed'), error, t })
    }
  })

  const handleSaveRetention = (): void => {
    const trimmed = displayedRetention.trim()
    if (trimmed === '') {
      saveRetentionM.mutate(null)
      return
    }
    const parsed = Number.parseInt(trimmed, 10)
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 3650) {
      toastFailure({
        title: t('settings.accounts.teams.retentionInvalid'),
        error: new Error(t('settings.accounts.teams.retentionInvalid')),
        t
      })
      return
    }
    saveRetentionM.mutate(parsed)
  }

  // 掉线、要重新登录、被限流：账户那一行要让人注意到。
  const accountNeedsAttention =
    !connected || authState === 'REAUTH_REQUIRED' || circuitState === 'OPEN'

  return (
    <Section helper={t('settings.accounts.teams.helper')}>
      {/* 1. Explicit opt-in Enable Teams toggle */}
      <Row
        htmlFor="teams-enabled-switch"
        label={t('settings.accounts.teams.enable.label')}
        helper={t('settings.accounts.teams.enable.helper')}
      >
        <Switch
          id="teams-enabled-switch"
          data-testid="teams-enable-switch"
          checked={enabled}
          disabled={toggleEnabledM.isPending}
          onCheckedChange={(checked) => toggleEnabledM.mutate(checked)}
        />
      </Row>

      {/* 2. Electron Sign-In / Disconnect */}
      <Row
        label={t('settings.accounts.teams.account.label')}
        helper={
          account?.email || account?.displayName ? (
            <span className={cn('flex items-start gap-1.5', accountNeedsAttention && 'text-warn')}>
              {accountNeedsAttention ? (
                <TriangleAlert size={14} className="mt-[3px] shrink-0" aria-hidden="true" />
              ) : (
                <Check size={14} className="mt-[3px] shrink-0" aria-hidden="true" />
              )}
              <span className="min-w-0 break-words">
                {account.displayName
                  ? `${account.displayName} (${account.email ?? ''})`
                  : account.email}
                {authDaysLeft != null ? ` · ${authExpiryLabel(t, authDaysLeft)}` : ''}
                {authState === 'REAUTH_REQUIRED' ? ` · ${t('teams.freshness.reauthRequired')}` : ''}
                {circuitState === 'OPEN' ? ` · ${t('teams.freshness.throttled')}` : ''}
              </span>
            </span>
          ) : (
            t('settings.accounts.teams.account.notConnected')
          )
        }
      >
        <div className="flex items-center gap-2">
          {preload ? (
            <>
              <Button
                type="button"
                variant={hasSession && authState === 'OK' ? 'secondary' : 'default'}
                size="sm"
                data-testid="teams-login-btn"
                disabled={!enabled}
                pending={loginM.isPending}
                onClick={() => loginM.mutate()}
              >
                <LoginIcon />
                {hasSession
                  ? t('settings.accounts.teams.account.reSignIn')
                  : t('settings.accounts.teams.account.signIn')}
              </Button>
              {hasSession && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid="teams-logout-btn"
                  pending={logoutM.isPending}
                  onClick={() => logoutM.mutate()}
                  className="text-fail hover:text-fail"
                >
                  <LogoutIcon />
                  {t('settings.accounts.teams.account.disconnect')}
                </Button>
              )}
            </>
          ) : (
            <span className="text-aux text-ink-fg-2">
              {t('settings.accounts.teams.desktopOnly')}
            </span>
          )}
        </div>
      </Row>

      {/* 3. Pause Teams Sync toggle */}
      <Row
        htmlFor="teams-pause-switch"
        label={t('settings.accounts.teams.pauseSync.label')}
        helper={t('settings.accounts.teams.pauseSync.helper')}
      >
        <Switch
          id="teams-pause-switch"
          data-testid="teams-pause-switch"
          checked={syncPaused}
          disabled={!enabled || togglePauseM.isPending}
          onCheckedChange={(checked) => togglePauseM.mutate(checked)}
        />
      </Row>

      {/* 4. Auto-sync read status to Teams toggle (default OFF, Owner Decision D3) */}
      <Row
        htmlFor="teams-auto-read-switch"
        label={t('settings.accounts.teams.autoMarkRead.label')}
        helper={t('settings.accounts.teams.autoMarkRead.helper')}
      >
        <Switch
          id="teams-auto-read-switch"
          data-testid="teams-auto-read-switch"
          checked={autoMarkReadOnView}
          disabled={!enabled || toggleAutoReadM.isPending}
          onCheckedChange={(checked) => toggleAutoReadM.mutate(checked)}
        />
      </Row>

      {/* 4b. Split left/right message layout toggle (default ON = split) */}
      <Row
        htmlFor="teams-message-layout-switch"
        label={t('settings.accounts.teams.messageLayout.label')}
        helper={t('settings.accounts.teams.messageLayout.helper')}
      >
        <Switch
          id="teams-message-layout-switch"
          data-testid="teams-message-layout-switch"
          checked={messageLayout === 'split'}
          disabled={!enabled || toggleMessageLayoutM.isPending}
          onCheckedChange={(checked) => toggleMessageLayoutM.mutate(checked ? 'split' : 'left')}
        />
      </Row>

      {/* 5. Local retention days setting (Owner Decision D4) */}
      <Row
        htmlFor="teams-retention-input"
        label={t('settings.accounts.teams.retention.label')}
        helper={t('settings.accounts.teams.retention.helper')}
      >
        <div className="flex items-center gap-2">
          <Input
            id="teams-retention-input"
            data-testid="teams-retention-input"
            type="number"
            min={1}
            max={3650}
            value={displayedRetention}
            onChange={(e) => setDraftRetention(e.target.value)}
            placeholder={t('settings.accounts.teams.retention.placeholder')}
            disabled={!enabled || saveRetentionM.isPending}
            className="h-8 w-28 text-aux"
            aria-describedby="teams-retention-unit"
          />
          <span id="teams-retention-unit" className="shrink-0 text-aux text-ink-fg-2">
            {t('settings.units.days')}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="teams-retention-save-btn"
            disabled={!enabled}
            pending={saveRetentionM.isPending}
            onClick={handleSaveRetention}
          >
            {t('common.save', { defaultValue: 'Save' })}
          </Button>
        </div>
      </Row>

      {/* 6. Manual cleanup for legacy ~/.teams-mcp-server/ (ONLY shown when legacyDirExists === true) */}
      {legacyDirExists && (
        <Row
          label={
            <span className="inline-flex items-center gap-1.5 text-warn">
              <TriangleAlert size={14} aria-hidden="true" />
              <span>{t('settings.accounts.teams.cleanupLegacy.label')}</span>
            </span>
          }
          helper={t('settings.accounts.teams.cleanupLegacy.helper')}
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="teams-cleanup-legacy-btn"
            disabled={!preload}
            pending={cleanupLegacyM.isPending}
            onClick={() => cleanupLegacyM.mutate()}
            className="text-fail hover:text-fail"
          >
            <Trash2 />
            {t('settings.accounts.teams.cleanupLegacy.button')}
          </Button>
        </Row>
      )}
    </Section>
  )
}
