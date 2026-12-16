import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudOff,
  KeyRound,
  MessageSquareMore,
  Pause,
  RefreshCw,
  ShieldAlert
} from 'lucide-react'

import { getTeamsApi } from '@shared/api/teams'
import { authExpiryLabel, formatAuthTime } from '@shared/components/davmail/reauthUi'
import { useTeamsEnabled, useTeamsIpcStatus, useTeamsStatus } from '@shared/components/teams/hooks'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { authExpiryLevel } from '@shared/lib/davmailThresholds'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useTeamsReauthStore } from '@shared/state/teams-reauth'
import { toastSuccess } from '@shared/state/toast'

const CELL = 'rounded-md border border-coral/30 bg-coral/5 p-3'
const CELL_LABEL = 'text-aux text-ink-fg-2 mb-1 flex items-center gap-1.5'

function authColor(authState: string, daysLeft: number | null): string {
  if (authState === 'REAUTH_REQUIRED' || authState === 'AUTH_REQUIRED') return 'text-fail'
  if (daysLeft !== null) {
    const lvl = authExpiryLevel(daysLeft)
    if (lvl === 'critical') return 'text-fail'
    if (lvl === 'warning') return 'text-warn'
    return 'text-ok'
  }
  return authState === 'OK' ? 'text-ink-fg' : 'text-warn'
}

export function TeamsHealthCard(): React.ReactElement | null {
  const { t, i18n } = useTranslation()
  const qc = useQueryClient()
  const api = getTeamsApi()
  const openReauth = useTeamsReauthStore((s) => s.openDialog)

  const ipcQ = useTeamsIpcStatus()
  const teamsEnabled = useTeamsEnabled()
  const enabledFlag = Boolean(teamsEnabled || ipcQ.data?.enabled || ipcQ.data?.hasSession)

  // query-optional: 与 IPC 健康状态互补，后台未就绪时按 IPC/降级态展示
  const statusQ = useTeamsStatus({
    enabled: enabledFlag,
    refetchIntervalMs: enabledFlag ? 10_000 : false
  })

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

  const s = statusQ.data
  const ipc = ipcQ.data

  if (!enabledFlag && !s?.enabled) {
    return null
  }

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

  const expiryLvl = authExpiryLevel(authDaysLeft)
  const authProblem =
    authState === 'REAUTH_REQUIRED' ||
    authState === 'AUTH_REQUIRED' ||
    expiryLvl === 'critical' ||
    expiryLvl === 'warning'

  let overallLevel: 'ok' | 'warning' | 'critical' = 'ok'
  if (authState === 'REAUTH_REQUIRED' || authState === 'AUTH_REQUIRED' || expiryLvl === 'critical') {
    overallLevel = 'critical'
  } else if (!connected && !syncPaused) {
    overallLevel = 'critical'
  } else if (syncPaused || circuitState === 'OPEN' || expiryLvl === 'warning') {
    overallLevel = 'warning'
  }

  const pill =
    overallLevel === 'critical'
      ? {
          cls: 'bg-fail/15 text-fail border-fail/30',
          icon: <ShieldAlert size={13} strokeWidth={2} />,
          label: t('admin.healthRow.davmail.critical')
        }
      : overallLevel === 'warning'
        ? {
            cls: 'bg-warn/15 text-warn border-warn/30',
            icon: <AlertTriangle size={13} strokeWidth={2} />,
            label: t('admin.healthRow.davmail.warning')
          }
        : {
            cls: 'bg-ok/15 text-ok border-ok/30',
            icon: <CheckCircle2 size={13} strokeWidth={2} />,
            label: t('admin.healthRow.davmail.ok')
          }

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
    <section className="space-y-3" data-section="teams" data-testid="teams-health-card">
      <h2
        tabIndex={-1}
        className="flex items-center gap-2 text-lead font-medium text-ink-fg outline-none"
      >
        <MessageSquareMore size={16} strokeWidth={1.75} className="text-coral" />
        {t('admin.teams.title')}
        <span className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-aux', pill.cls)}>
          {pill.icon}
          {pill.label}
        </span>
      </h2>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {/* 1. Bridge status */}
        <div className={CELL}>
          <div className={CELL_LABEL}>
            {connected ? (
              <Cloud size={11} strokeWidth={2} className="text-ok" />
            ) : (
              <CloudOff size={11} strokeWidth={2} className="text-fail" />
            )}
            {t('admin.teams.bridge')}
          </div>
          <div className={cn('text-lead tabular-nums', connected ? 'text-ok' : 'text-fail')}>
            {connected ? t('admin.davmail.reachable') : t('admin.davmail.unreachable')}
          </div>
          <div className="mt-1 truncate text-aux text-ink-fg-3">
            {s?.account?.email || s?.account?.displayName || `127.0.0.1:${s?.bridgePort ?? 18790}`}
          </div>
        </div>

        {/* 2. Sync status + count */}
        <div className={CELL}>
          <div className={CELL_LABEL}>
            <RefreshCw size={11} strokeWidth={2} className={isSyncing ? 'animate-spin text-coral' : 'text-ok'} />
            {t('admin.teams.syncStatus')}
          </div>
          <div className="text-lead tabular-nums text-ink-fg">
            {t('admin.teams.conversationsCount', { count: conversationCount })}
          </div>
          <div className="mt-1 text-aux text-ink-fg-3">
            {isSyncing
              ? syncProgress?.phase === 'syncing_messages' && syncProgress.conversationsTotal > 0
                ? t('teams.sync.progressMessages', {
                    synced: syncProgress.conversationsSynced,
                    total: syncProgress.conversationsTotal,
                    messages: syncProgress.messagesSynced
                  })
                : t('teams.sync.progressDiscovering')
              : lastSyncText
                ? t('admin.teams.lastSync', { time: lastSyncText })
                : t('admin.teams.neverSynced')}
          </div>
          {!syncPaused && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="admin-teams-sync-btn"
              disabled={isSyncing}
              pending={syncNowM.isPending}
              onClick={() => syncNowM.mutate()}
              className="-ml-1 mt-2"
            >
              {t('teams.sync.syncNowAction')}
            </Button>
          )}
        </div>

        {/* 3. Corporate 30-day session expiry + Re-auth CTA */}
        <div className={CELL}>
          <div className={CELL_LABEL}>
            <KeyRound size={11} strokeWidth={2} className={authColor(authState, authDaysLeft)} />
            {t('davmailReauth.card.authTitle')}
          </div>
          <div
            className={cn('text-aux font-medium', authColor(authState, authDaysLeft))}
            data-testid="teams-auth-expiry"
          >
            {authState === 'REAUTH_REQUIRED' || authState === 'AUTH_REQUIRED' ? (
              t('teams.reauth.expiredNow')
            ) : expiresText ? (
              <HoverTip text={t('admin.davmail.expiresAt', { time: expiresText })} portal>
                <span tabIndex={0}>{authExpiryLabel(t, authDaysLeft)}</span>
              </HoverTip>
            ) : (
              authExpiryLabel(t, authDaysLeft)
            )}
          </div>
          <div className="mt-1 text-aux text-ink-fg-3">
            {lastRefreshText
              ? t('davmailReauth.card.lastRefresh', { time: lastRefreshText })
              : t('admin.teams.noRefreshYet')}
          </div>
          <Button
            type="button"
            variant={authProblem ? 'default' : 'ghost'}
            size="sm"
            data-testid="admin-teams-reauth-btn"
            data-emphasis={authProblem ? 'primary' : undefined}
            className="-ml-1 mt-2"
            onClick={openReauth}
          >
            {t('teams.reauth.quickBtn')}
          </Button>
        </div>

        {/* 4. Circuit breaker & Queue */}
        <div className={CELL}>
          <div className={CELL_LABEL}>
            {syncPaused ? (
              <Pause size={11} strokeWidth={2} className="text-warn" />
            ) : circuitState === 'OPEN' ? (
              <AlertCircle size={11} strokeWidth={2} className="text-fail" />
            ) : (
              <CheckCircle2 size={11} strokeWidth={2} className="text-ok" />
            )}
            {t('admin.teams.rateLimitTitle')}
          </div>
          <div
            className={cn(
              'text-lead tabular-nums',
              circuitState === 'OPEN' ? 'text-fail' : syncPaused ? 'text-warn' : 'text-ok'
            )}
          >
            {syncPaused
              ? t('teams.freshness.paused')
              : circuitState === 'OPEN'
                ? t('admin.teams.circuitOpen')
                : t('admin.teams.circuitClosed')}
          </div>
          <div className="mt-1 text-aux text-ink-fg-3">
            {t('admin.teams.queueDepth', { count: totalQueue })}
          </div>
        </div>
      </div>
    </section>
  )
}
