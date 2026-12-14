// roadmap §4.5.1-3 — DavMail backend health card for AdminPage.
//
// 直读 sync_state davmail.* keys via admin:davmailHealth IPC (better-sqlite3,
// ~1ms). Polls every 10s — matches existing AdminPage cadence; the
// 60s server-side watchdog tick is the real upper bound for staleness.
//
// Hidden entirely when watchdog hasn't ticked (enabled=false), so installs
// still on applescript backend don't see an empty card. 读取中 / 读失败时还不知道
// enabled，改按 MAILAGENT_BACKEND 判断：只有用 DavMail 的机器才占位和报错。

import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { qk } from '@shared/lib/queryKeys'
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudOff,
  KeyRound,
  Pause,
  RefreshCw,
  ShieldAlert
} from 'lucide-react'

import type { DavMailHealthData } from '@shared/api/types'
import {
  authExpiryLabel,
  formatAuthTime,
  hasAuthProblem
} from '@shared/components/davmail/reauthUi'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { useEnvValue } from '@shared/components/settings/tabs/mcp-service/mcpServiceUtils'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { authExpiryLevel } from '@shared/lib/davmailThresholds'
import { formatRelative } from '@shared/lib/formatRelative'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useDavMailReauthStore } from '@shared/state/davmail-reauth'
import { useEnvStore } from '@shared/state/env'

function levelStyles(level: DavMailHealthData['level']): {
  pill: string
  icon: React.ReactNode
} {
  switch (level) {
    case 'critical':
      return {
        pill: 'bg-fail/15 text-fail border-fail/30',
        icon: <ShieldAlert size={13} strokeWidth={2} />
      }
    case 'warning':
      return {
        pill: 'bg-warn/15 text-warn border-warn/30',
        icon: <AlertTriangle size={13} strokeWidth={2} />
      }
    case 'unknown':
      return {
        pill: 'bg-ink-fg/10 text-ink-fg-2 border-ink-border',
        icon: <AlertCircle size={13} strokeWidth={2} />
      }
    default:
      return {
        pill: 'bg-ok/15 text-ok border-ok/30',
        icon: <CheckCircle2 size={13} strokeWidth={2} />
      }
  }
}

function authExpiryColor(daysLeft: number | null): string {
  if (daysLeft === null) return 'text-ink-fg-3'
  const level = authExpiryLevel(daysLeft)
  if (level === 'critical') return 'text-fail'
  if (level === 'warning') return 'text-warn'
  return 'text-ok'
}

const CELL = 'rounded-md border border-coral/30 bg-coral/5 p-3'
const CELL_LABEL = 'text-aux text-ink-fg-2 mb-1 flex items-center gap-1.5'

/** 技术名只给要排查的人看：悬停或键盘聚焦才出现。 */
function TechTip({ tip, children }: { tip: string; children: string }): React.ReactElement {
  return (
    <HoverTip text={tip} portal>
      <span
        tabIndex={0}
        className="rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
      >
        {children}
      </span>
    </HoverTip>
  )
}

export function DavMailHealthCard(): React.ReactElement | null {
  const { t, i18n } = useTranslation()
  const mailApi = useMailApi()
  const openReauth = useDavMailReauthStore((s) => s.openDialog)
  const q = useQuery({
    queryKey: qk.admin.davmailHealth(),
    queryFn: () => mailApi.admin.davmailHealth(),
    staleTime: 5_000,
    refetchInterval: 10_000
  })

  const usesDavMail = useEnvValue('MAILAGENT_BACKEND') === 'davmail'
  useEffect(() => {
    // 设置页之外没有别处会读 .env，直接打开看板时要自己读一次。
    const env = useEnvStore.getState()
    if (env.state.status === 'idle') void env.refresh()
  }, [])

  if (!q.data) {
    if (!usesDavMail) return null
    return (
      <section className="space-y-3" data-section="davmail">
        <h2
          tabIndex={-1}
          className="text-lead text-ink-fg font-medium flex items-center gap-2 outline-none"
        >
          <Cloud size={16} strokeWidth={1.75} className="text-info" />
          {t('admin.davmail.title')}
        </h2>
        {q.isError ? (
          <div
            role="alert"
            className="flex min-h-[104px] flex-wrap items-center justify-between gap-3 rounded-md border border-fail/30 bg-fail/10 p-3"
          >
            <div className="min-w-0 text-aux">
              <div className="font-medium text-fail">{t('admin.davmail.loadError')}</div>
              <div className="mt-1 text-ink-fg-2">{t('admin.loadErrorHint')}</div>
            </div>
            <Button
              variant="secondary"
              size="sm"
              pending={q.isFetching}
              onClick={() => void q.refetch()}
            >
              <RefreshCw strokeWidth={2} />
              {t('common.reload')}
            </Button>
          </div>
        ) : (
          <div
            role="status"
            aria-label={t('admin.loading')}
            className="grid grid-cols-2 md:grid-cols-4 gap-3"
          >
            {['imap', 'smtp', 'auth', 'throttle'].map((cell) => (
              <div key={cell} className={cn(CELL, 'min-h-[104px]')}>
                <Skeleton rows={2} width="2/3" />
              </div>
            ))}
          </div>
        )}
      </section>
    )
  }
  const h = q.data
  // 未启用 davmail backend (watchdog 从没 tick) → 隐藏整张卡片
  if (!h.enabled) return null

  const lvl = levelStyles(h.level)
  // 老后端不发 auth_days_left（undefined）→ 与「未记录」同样处理。
  const authDaysLeft = h.auth_days_left ?? null
  const expiresAt = formatAuthTime(h.auth_expires_at, i18n.language)
  const authColor = authExpiryColor(authDaysLeft)
  // 认证类异常才把按钮提成主色。
  const authProblem = hasAuthProblem(h)

  return (
    <section className="space-y-3" data-section="davmail">
      <h2
        tabIndex={-1}
        className="text-lead text-ink-fg font-medium flex items-center gap-2 outline-none"
      >
        <Cloud size={16} strokeWidth={1.75} className="text-info" />
        {t('admin.davmail.title')}
        <span
          className={cn(
            'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-aux border',
            lvl.pill
          )}
        >
          {lvl.icon}
          {t(`admin.healthRow.davmail.${h.level}`)}
        </span>
        {h.last_probe_at && (
          <span className="text-aux font-normal text-ink-fg-3">
            {t('admin.davmail.lastProbe', { time: formatRelative(h.last_probe_at, t) })}
          </span>
        )}
      </h2>
      {q.isError && (
        <StaleDataNotice updatedAt={q.dataUpdatedAt} onRetry={() => void q.refetch()} />
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {/* IMAP probe */}
        <div className={CELL}>
          <div className={CELL_LABEL}>
            {h.imap_reachable ? (
              <Cloud size={11} strokeWidth={2} className="text-ok" />
            ) : (
              <CloudOff size={11} strokeWidth={2} className="text-fail" />
            )}
            {t('admin.davmail.imap')}
          </div>
          <div className={cn('text-lead tabular-nums', h.imap_reachable ? 'text-ok' : 'text-fail')}>
            {t(h.imap_reachable ? 'admin.davmail.reachable' : 'admin.davmail.unreachable')}
          </div>
          {h.consecutive_imap_failures > 0 && (
            <div className="text-aux text-ink-fg-3 mt-1">
              {t('admin.davmail.failures', { n: h.consecutive_imap_failures })}
            </div>
          )}
          {/* L2a: TCP 可达但 LOGIN 失败 = token 劣化 (能发不能收) */}
          {h.imap_login_ok === false && (
            <div className="text-aux text-fail mt-1">
              {t('admin.davmail.loginFailed')}
              {(h.consecutive_login_failures ?? 0) > 0 &&
                // "×2/3" tells the user how close this is to tripping critical; a bare "×2"
                // left them guessing. Both producers send the threshold now (issue #68), but an
                // older backend still won't — fall back to the bare count rather than printing
                // an assumed 3 (see DavMailHealthData).
                (h.login_fail_threshold != null
                  ? ` ×${h.consecutive_login_failures}/${h.login_fail_threshold}`
                  : ` ×${h.consecutive_login_failures}`)}
            </div>
          )}
        </div>

        {/* SMTP probe */}
        <div className={CELL}>
          <div className={CELL_LABEL}>
            {h.smtp_reachable ? (
              <Cloud size={11} strokeWidth={2} className="text-ok" />
            ) : (
              <CloudOff size={11} strokeWidth={2} className="text-fail" />
            )}
            {t('admin.davmail.smtp')}
          </div>
          <div className={cn('text-lead tabular-nums', h.smtp_reachable ? 'text-ok' : 'text-fail')}>
            {t(h.smtp_reachable ? 'admin.davmail.reachable' : 'admin.davmail.unreachable')}
          </div>
          {h.consecutive_smtp_failures > 0 && (
            <div className="text-aux text-ink-fg-3 mt-1">
              {t('admin.davmail.failures', { n: h.consecutive_smtp_failures })}
            </div>
          )}
        </div>

        {/* 登录到期（最近一次交互认证 + 租户登录有效期）。token.dat 每小时随 refresh 重写，
            它的修改时间只作信息展示，不参与分级。 */}
        <div className={CELL}>
          <div className={CELL_LABEL}>
            <KeyRound size={11} strokeWidth={2} className={authColor} />
            {t('davmailReauth.card.authTitle')}
          </div>
          <div
            className={cn('text-aux font-medium', authColor)}
            data-testid="davmail-auth-expiry"
          >
            {expiresAt ? (
              <TechTip tip={t('admin.davmail.expiresAt', { time: expiresAt })}>
                {authExpiryLabel(t, authDaysLeft)}
              </TechTip>
            ) : (
              authExpiryLabel(t, authDaysLeft)
            )}
          </div>
          <div className="text-aux text-ink-fg-3 mt-1">
            <TechTip
              tip={t('admin.davmail.tokenHint', {
                time: formatAuthTime(h.token_mtime_iso, i18n.language) ?? '—'
              })}
            >
              {t('davmailReauth.card.lastRefresh', {
                time: formatRelative(h.token_mtime_iso, t)
              })}
            </TechTip>
          </div>
          <Button
            variant={authProblem ? 'default' : 'ghost'}
            size="sm"
            className="mt-2 -ml-1"
            data-emphasis={authProblem ? 'primary' : undefined}
            onClick={openReauth}
          >
            {t('davmailReauth.entry.button')}
          </Button>
        </div>

        {/* EWS throttling + backfill state */}
        <div className={CELL}>
          <div className={CELL_LABEL}>
            {h.throttle_events_5min >= 3 ? (
              <AlertTriangle size={11} strokeWidth={2} className="text-warn" />
            ) : h.throttle_events_5min > 0 ? (
              <AlertTriangle size={11} strokeWidth={2} className="text-ink-fg-2" />
            ) : (
              <CheckCircle2 size={11} strokeWidth={2} className="text-ok" />
            )}
            <TechTip tip={t('admin.davmail.throttleHint')}>{t('admin.davmail.throttle')}</TechTip>
          </div>
          <div
            className={cn(
              'text-lead tabular-nums',
              h.throttle_events_5min >= 3
                ? 'text-warn'
                : h.throttle_events_5min > 0
                  ? 'text-ink-fg'
                  : 'text-ok'
            )}
          >
            {t('admin.davmail.throttleCount', { n: h.throttle_events_5min })}
          </div>
          {h.uid_backfill_paused && (
            <div className="text-aux text-warn mt-1 flex items-center gap-1">
              <Pause size={10} strokeWidth={2} />
              <TechTip tip={t('admin.davmail.backfillHint')}>
                {t('admin.davmail.backfillPaused')}
              </TechTip>
            </div>
          )}
        </div>
      </div>

      {/* OAuth error banner */}
      {h.last_oauth_error && (
        <div className="rounded-md border border-fail/40 bg-fail/10 p-3">
          <div className="flex items-start gap-2">
            <ShieldAlert size={14} strokeWidth={2} className="text-fail shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <div className="text-aux font-medium text-fail mb-1">
                {t('admin.davmail.oauthError')}
                {h.last_oauth_error_at && (
                  <span className="text-aux font-normal text-ink-fg-3 ml-2">
                    {formatRelative(h.last_oauth_error_at, t)}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-aux text-ink-fg-2">
                <span>{t('davmailReauth.card.oauthErrorHint')}</span>
                {/* 次要样式：此时登录到期格里的按钮已是主色，一屏不放两个主色按钮。 */}
                <Button variant="secondary" size="sm" onClick={openReauth}>
                  {t('davmailReauth.entry.button')}
                </Button>
                {/* DavMail 日志原文只给排查用，不进正文。 */}
                <CopyDetailsButton details={h.last_oauth_error} />
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
