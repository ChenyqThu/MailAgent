// roadmap §4.5.1-3 — DavMail backend health section for AdminPage.
//
// 直读 sync_state davmail.* keys via admin:davmailHealth IPC (better-sqlite3,
// ~1ms). Polls every 10s — matches existing AdminPage cadence; the
// 60s server-side watchdog tick is the real upper bound for staleness.
//
// Hidden entirely when watchdog hasn't ticked (enabled=false), so installs
// still on applescript backend don't see an empty card. 读取中 / 读失败时还不知道
// enabled，改按 MAILAGENT_BACKEND 判断：只有用 DavMail 的机器才占位和报错。

import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import {
  authExpiryLabel,
  formatAuthTime,
  hasAuthProblem
} from '@shared/components/davmail/reauthUi'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { Button } from '@shared/components/ui/button'
import { Surface } from '@shared/components/ui/Surface'
import { authExpiryLevel } from '@shared/lib/davmailThresholds'
import { formatRelative } from '@shared/lib/formatRelative'
import { useDavMailReauthStore } from '@shared/state/davmail-reauth'
import { useEnvStore } from '@shared/state/env'

import { davmailHealth } from './channelHealth'
import { OpsLoadError, OpsRow, OpsRows, OpsSection, TechTip } from './OpsSection'
import { useDavMailChannel } from './useChannelQueries'

function authExpiryColor(daysLeft: number | null): string {
  if (daysLeft === null) return 'text-ink-fg-2'
  const level = authExpiryLevel(daysLeft)
  if (level === 'critical') return 'text-fail'
  if (level === 'warning') return 'text-warn'
  return 'text-ink-fg'
}

export function DavMailHealthCard(): React.ReactElement | null {
  const { t, i18n } = useTranslation()
  const openReauth = useDavMailReauthStore((s) => s.openDialog)
  const { query: q, shown } = useDavMailChannel()

  useEffect(() => {
    // 设置页之外没有别处会读 .env，直接打开看板时要自己读一次。
    const env = useEnvStore.getState()
    if (env.state.status === 'idle') void env.refresh()
  }, [])

  if (!shown) return null

  if (!q.data) {
    return (
      <OpsSection section="davmail" title={t('admin.davmail.title')}>
        {q.isError ? (
          <OpsLoadError
            title={t('admin.davmail.loadError')}
            retrying={q.isFetching}
            onRetry={() => void q.refetch()}
          />
        ) : (
          <div role="status" aria-label={t('admin.loading')}>
            <Skeleton rows={4} width="2/3" />
          </div>
        )}
      </OpsSection>
    )
  }
  const h = q.data

  // 老后端不发 auth_days_left（undefined）→ 与「未记录」同样处理。
  const authDaysLeft = h.auth_days_left ?? null
  const expiresAt = formatAuthTime(h.auth_expires_at, i18n.language)
  const authProblem = hasAuthProblem(h)

  const loginFailures = h.consecutive_login_failures ?? 0
  const loginFailedText =
    loginFailures > 0
      ? t('admin.davmail.loginFailedCount', { n: loginFailures })
      : t('admin.davmail.loginFailed')

  const reachable = (ok: boolean): React.ReactElement => (
    <span className={ok ? undefined : 'text-fail'}>
      {t(ok ? 'admin.davmail.reachable' : 'admin.davmail.unreachable')}
    </span>
  )

  return (
    <OpsSection
      section="davmail"
      title={t('admin.davmail.title')}
      status={davmailHealth(t, h)}
      meta={
        h.last_probe_at
          ? t('admin.davmail.lastProbe', { time: formatRelative(h.last_probe_at, t) })
          : null
      }
    >
      {q.isError && (
        <StaleDataNotice updatedAt={q.dataUpdatedAt} onRetry={() => void q.refetch()} />
      )}

      {h.last_oauth_error && (
        <Surface className="text-aux text-ink-fg-2">
          <div>
            <span className="font-medium text-fail">{t('admin.davmail.oauthError')}</span>
            {h.last_oauth_error_at && (
              <span className="ml-2">{formatRelative(h.last_oauth_error_at, t)}</span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <span>{t('davmailReauth.card.oauthErrorHint')}</span>
            <Button variant="secondary" size="sm" onClick={openReauth}>
              {t('davmailReauth.entry.button')}
            </Button>
            {/* DavMail 日志原文只给排查用，不进正文。 */}
            <CopyDetailsButton details={h.last_oauth_error} />
          </div>
        </Surface>
      )}

      <OpsRows>
        <OpsRow
          label={t('admin.davmail.imap')}
          value={reachable(h.imap_reachable)}
          notes={
            <>
              {h.consecutive_imap_failures > 0 && (
                <div>{t('admin.davmail.failures', { n: h.consecutive_imap_failures })}</div>
              )}
              {/* L2a: TCP 可达但 LOGIN 失败 = token 劣化 (能发不能收) */}
              {h.imap_login_ok === false && (
                <div className="text-fail">
                  {/* 失败几次算严重由后台给（issue #68）；老后端不发就不说，不能当成 3 次。 */}
                  {h.login_fail_threshold != null ? (
                    <TechTip tip={t('admin.davmail.loginThreshold', { n: h.login_fail_threshold })}>
                      {loginFailedText}
                    </TechTip>
                  ) : (
                    loginFailedText
                  )}
                </div>
              )}
            </>
          }
        />
        <OpsRow
          label={t('admin.davmail.smtp')}
          value={reachable(h.smtp_reachable)}
          notes={
            h.consecutive_smtp_failures > 0
              ? t('admin.davmail.failures', { n: h.consecutive_smtp_failures })
              : null
          }
        />
        {/* 登录到期（最近一次交互认证 + 租户登录有效期）。token.dat 每小时随 refresh 重写，
            它的修改时间只作信息展示，不参与分级。 */}
        <OpsRow
          label={t('davmailReauth.card.authTitle')}
          notes={
            <TechTip
              tip={t('admin.davmail.tokenHint', {
                time: formatAuthTime(h.token_mtime_iso, i18n.language) ?? '—'
              })}
            >
              {t('davmailReauth.card.lastRefresh', { time: formatRelative(h.token_mtime_iso, t) })}
            </TechTip>
          }
          value={
            <span className={authExpiryColor(authDaysLeft)} data-testid="davmail-auth-expiry">
              {expiresAt ? (
                <TechTip tip={t('admin.davmail.expiresAt', { time: expiresAt })}>
                  {authExpiryLabel(t, authDaysLeft)}
                </TechTip>
              ) : (
                authExpiryLabel(t, authDaysLeft)
              )}
            </span>
          }
          action={
            <Button
              variant={authProblem ? 'secondary' : 'ghost'}
              size="sm"
              data-attention={authProblem || undefined}
              onClick={openReauth}
            >
              {t('davmailReauth.entry.button')}
            </Button>
          }
        />
        <OpsRow
          label={
            <TechTip tip={t('admin.davmail.throttleHint')}>{t('admin.davmail.throttle')}</TechTip>
          }
          value={
            <span className={h.throttle_events_5min >= 3 ? 'text-warn' : undefined}>
              {t('admin.davmail.throttleCount', { n: h.throttle_events_5min })}
            </span>
          }
          notes={
            h.uid_backfill_paused ? (
              <span className="text-warn">
                <TechTip tip={t('admin.davmail.backfillHint')}>
                  {t('admin.davmail.backfillPaused')}
                </TechTip>
              </span>
            ) : null
          }
        />
      </OpsRows>
    </OpsSection>
  )
}
