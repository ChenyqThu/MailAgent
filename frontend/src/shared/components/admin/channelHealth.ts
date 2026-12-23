// DavMail 和 Teams 两条通道的状态词、颜色和原因。左列的健康状态和正文的小节标题共用。

import type { TFunction } from 'i18next'

import type { DavMailHealthData } from '@shared/api/types'
import { authExpiryLabel } from '@shared/components/davmail/reauthUi'
import { authExpiryLevel } from '@shared/lib/davmailThresholds'

export type HealthTone = 'ok' | 'warn' | 'fail' | 'unknown'

export interface ChannelHealth {
  tone: HealthTone
  label: string
  /** 为什么是这个状态，带「严重」或「警告」。正常时没有。 */
  detail?: string
}

function detail(t: TFunction, severity: 'critical' | 'warning', reasons: string[]): string {
  const word = t(`admin.healthRow.severity.${severity}`)
  if (reasons.length === 0) return word
  return t('admin.healthRow.detail', {
    severity: word,
    reason: reasons.join(t('admin.healthRow.reasonSeparator'))
  })
}

/** 状态由后台算好（davmail_watchdog.py 的 `_compute_overall_level`），这里只说原因。 */
export function davmailHealth(t: TFunction, h: DavMailHealthData): ChannelHealth {
  const label = t(`admin.healthRow.davmail.${h.level}`)
  if (h.level === 'ok') return { tone: 'ok', label }
  if (h.level === 'unknown') {
    return { tone: 'unknown', label, detail: t('admin.healthRow.reason.notProbed') }
  }
  const reasons: string[] = []
  const daysLeft = h.auth_days_left ?? null
  const expiry = authExpiryLevel(daysLeft)
  if (h.level === 'critical') {
    if (h.last_oauth_error) reasons.push(t('admin.davmail.oauthError'))
    if (!h.imap_reachable) reasons.push(t('admin.healthRow.reason.imapDown'))
    if (!h.smtp_reachable) reasons.push(t('admin.healthRow.reason.smtpDown'))
    if (h.imap_login_ok === false) reasons.push(t('admin.healthRow.reason.loginRejected'))
    if (expiry === 'critical') reasons.push(authExpiryLabel(t, daysLeft))
  } else if (expiry !== null) {
    reasons.push(authExpiryLabel(t, daysLeft))
  } else {
    reasons.push(t('admin.healthRow.reason.throttled', { n: h.throttle_events_5min }))
  }
  return {
    tone: h.level === 'critical' ? 'fail' : 'warn',
    label,
    detail: detail(t, h.level, reasons)
  }
}

export interface TeamsHealthInput {
  authState: string
  authDaysLeft: number | null
  connected: boolean
  syncPaused: boolean
  circuitState: string
}

export function teamsHealth(t: TFunction, s: TeamsHealthInput): ChannelHealth {
  const expiry = authExpiryLevel(s.authDaysLeft)
  const signedOut = s.authState === 'REAUTH_REQUIRED' || s.authState === 'AUTH_REQUIRED'
  if (signedOut || expiry === 'critical') {
    return {
      tone: 'fail',
      label: t('admin.healthRow.teams.reauthRequired'),
      detail: detail(t, 'critical', [t('admin.healthRow.reason.teamsSignedOut')])
    }
  }
  if (!s.connected && !s.syncPaused) {
    return {
      tone: 'fail',
      label: t('admin.healthRow.unreachable'),
      detail: detail(t, 'critical', [t('admin.healthRow.reason.teamsDown')])
    }
  }
  const reasons: string[] = []
  if (expiry === 'warning') reasons.push(authExpiryLabel(t, s.authDaysLeft))
  if (s.circuitState === 'OPEN') reasons.push(t('admin.teams.circuitOpen'))
  if (s.syncPaused) reasons.push(t('admin.healthRow.reason.teamsPaused'))
  if (reasons.length === 0) return { tone: 'ok', label: t('admin.healthRow.davmail.ok') }
  return {
    tone: 'warn',
    label: s.syncPaused ? t('teams.freshness.paused') : t('admin.healthRow.davmail.warning'),
    detail: detail(t, 'warning', reasons)
  }
}
