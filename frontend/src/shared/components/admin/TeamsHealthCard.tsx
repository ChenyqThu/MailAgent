import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { getTeamsApi } from '@shared/api/teams'
import { authExpiryLabel, formatAuthTime } from '@shared/components/davmail/reauthUi'
import { Button } from '@shared/components/ui/button'
import { authExpiryLevel } from '@shared/lib/davmailThresholds'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useTeamsReauthStore } from '@shared/state/teams-reauth'
import { toastSuccess } from '@shared/state/toast'

import { teamsHealth } from './channelHealth'
import { OpsRow, OpsRows, OpsSection, TechTip } from './OpsSection'
import { useTeamsChannel } from './useChannelQueries'

function authColor(signedOut: boolean, authState: string, daysLeft: number | null): string {
  if (signedOut) return 'text-fail'
  if (daysLeft !== null) {
    const lvl = authExpiryLevel(daysLeft)
    if (lvl === 'critical') return 'text-fail'
    if (lvl === 'warning') return 'text-warn'
    return 'text-ink-fg'
  }
  return authState === 'OK' ? 'text-ink-fg' : 'text-warn'
}

export function TeamsHealthCard(): React.ReactElement | null {
  const { t, i18n } = useTranslation()
  const qc = useQueryClient()
  const api = getTeamsApi()
  const openReauth = useTeamsReauthStore((s) => s.openDialog)

  const { ipc, statusQuery, shown } = useTeamsChannel()

  const syncNowM = useMutation({
    mutationFn: () => api.syncNow(),
    onSuccess: (res) => {
      if (res.triggered) toastSuccess(t('teams.sync.triggeredToast'))
      void qc.invalidateQueries({ queryKey: qk.teams.all() })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.sync.syncFailed'), error, t })
    }
  })

  if (!shown) return null

  // 应用自己的连接状态优先，后台那份没读到时照样能显示这一节。
  const s = statusQuery.data

  const connected = ipc?.connected ?? s?.connected ?? false
  const authState = String(ipc?.authState ?? s?.authState ?? 'AUTH_REQUIRED').toUpperCase()
  const syncPaused = ipc?.syncPaused ?? s?.syncPaused ?? false
  const circuitState = String(ipc?.circuitState ?? s?.circuitState ?? 'CLOSED').toUpperCase()
  const authDaysLeft = ipc?.authDaysLeft ?? s?.authDaysLeft ?? null
  const authExpiresAtMs = ipc?.authExpiresAtMs ?? s?.authExpiresAtMs ?? null
  const lastRefreshAtMs = ipc?.lastRefreshAtMs ?? s?.account?.lastRefreshAtMs ?? null
  const conversationCount = s?.conversationCount ?? 0
  const lastSyncAtMs = s?.lastSyncAtMs ?? null
  const syncProgress = s?.syncProgress ?? null
  const queueDepth = s?.queueDepth ?? { p0: 0, p1: 0, p2: 0 }
  const totalQueue = queueDepth.p0 + queueDepth.p1 + queueDepth.p2

  const signedOut = authState === 'REAUTH_REQUIRED' || authState === 'AUTH_REQUIRED'
  const authProblem = signedOut || authExpiryLevel(authDaysLeft) !== null
  const status = teamsHealth(t, { authState, authDaysLeft, connected, syncPaused, circuitState })

  const expiresText =
    authExpiresAtMs !== null
      ? formatAuthTime(new Date(authExpiresAtMs).toISOString(), i18n.language)
      : null
  const lastRefreshText =
    lastRefreshAtMs !== null
      ? formatAuthTime(new Date(lastRefreshAtMs).toISOString(), i18n.language)
      : null
  const lastSyncText =
    lastSyncAtMs !== null
      ? formatAuthTime(new Date(lastSyncAtMs).toISOString(), i18n.language)
      : null

  const isSyncing =
    syncNowM.isPending ||
    syncProgress?.phase === 'discovering' ||
    syncProgress?.phase === 'syncing_messages' ||
    syncProgress?.phase === 'backfilling'

  return (
    <OpsSection
      section="teams"
      testId="teams-health-card"
      title={t('admin.teams.title')}
      status={status}
    >
      <OpsRows>
        <OpsRow
          label={t('admin.teams.bridge')}
          notes={
            <div className="break-all">
              {s?.account?.email ||
                s?.account?.displayName ||
                `127.0.0.1:${s?.bridgePort ?? 18790}`}
            </div>
          }
          value={
            <span className={connected ? undefined : 'text-fail'}>
              {t(connected ? 'admin.davmail.reachable' : 'admin.davmail.unreachable')}
            </span>
          }
        />

        <OpsRow
          label={t('admin.teams.syncStatus')}
          notes={
            isSyncing
              ? syncProgress?.phase === 'syncing_messages' && syncProgress.conversationsTotal > 0
                ? t('teams.sync.progressMessages', {
                    synced: syncProgress.conversationsSynced,
                    total: syncProgress.conversationsTotal,
                    messages: syncProgress.messagesSynced
                  })
                : t('teams.sync.progressDiscovering')
              : lastSyncText
                ? t('admin.teams.lastSync', { time: lastSyncText })
                : t('admin.teams.neverSynced')
          }
          value={t('admin.teams.conversationsCount', { count: conversationCount })}
          action={
            syncPaused ? null : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="admin-teams-sync-btn"
                pending={isSyncing}
                onClick={() => syncNowM.mutate()}
              >
                {t('teams.sync.syncNowAction')}
              </Button>
            )
          }
        />

        <OpsRow
          label={t('davmailReauth.card.authTitle')}
          notes={
            lastRefreshText
              ? t('davmailReauth.card.lastRefresh', { time: lastRefreshText })
              : t('admin.teams.noRefreshYet')
          }
          value={
            <span
              className={authColor(signedOut, authState, authDaysLeft)}
              data-testid="teams-auth-expiry"
            >
              {signedOut ? (
                t('teams.reauth.expiredNow')
              ) : expiresText ? (
                <TechTip tip={t('admin.davmail.expiresAt', { time: expiresText })}>
                  {authExpiryLabel(t, authDaysLeft)}
                </TechTip>
              ) : (
                authExpiryLabel(t, authDaysLeft)
              )}
            </span>
          }
          action={
            <Button
              type="button"
              variant={authProblem ? 'secondary' : 'ghost'}
              size="sm"
              data-testid="admin-teams-reauth-btn"
              data-attention={authProblem || undefined}
              onClick={openReauth}
            >
              {t('teams.reauth.quickBtn')}
            </Button>
          }
        />

        <OpsRow
          label={t('admin.teams.rateLimitTitle')}
          notes={t('admin.teams.queueDepth', { count: totalQueue })}
          value={
            <span
              className={
                circuitState === 'OPEN' ? 'text-fail' : syncPaused ? 'text-warn' : undefined
              }
            >
              {syncPaused
                ? t('teams.freshness.paused')
                : circuitState === 'OPEN'
                  ? t('admin.teams.circuitOpen')
                  : t('admin.teams.circuitClosed')}
            </span>
          }
        />
      </OpsRows>
    </OpsSection>
  )
}
