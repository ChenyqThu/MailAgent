// DavMail 重新认证的纯展示逻辑（task 10-28-davmail-self-reauth）。弹窗、设置页、看板卡片共用。

import type { TFunction } from 'i18next'

import type { DavMailHealthData } from '@shared/api/types'
import type { DavmailManagedError } from '@shared/davmailManagedContract'
import { authExpiryLevel } from '@shared/lib/davmailThresholds'
import { describeError } from '@shared/lib/describeError'
import { asWriteError } from '@shared/lib/ipcErrors'
import { redactSecrets } from '@shared/lib/redactSecrets'

/** 内置 DavMail 的主进程返回的失败：message 直接给用户看，技术原因在 detail。 */
export class ManagedAuthError extends Error {
  readonly detail: string
  constructor({ code, message, detail }: DavmailManagedError) {
    super(message)
    this.detail = [code, detail].filter(Boolean).join('\n')
  }
}

export interface AuthFailure {
  text: string
  details: string
}

/** 认证请求本身失败时的说法。后台拒绝认证（E_INVALID_STATE）时，原文就是写给用户看的。 */
export function describeAuthError(err: unknown, t: TFunction): AuthFailure {
  if (err instanceof ManagedAuthError) {
    return { text: err.message, details: redactSecrets(err.detail) }
  }
  const { code, message } = asWriteError(err)
  const described = describeError(err, t)
  return {
    text: code === 'E_INVALID_STATE' ? message : described.message,
    details: described.details
  }
}

/**
 * 「完成认证」按钮可不可点的粗判。🔴 回调地址的解析规则只在后端有一份
 * （`src/mail/davmail_reauth.py`），这里不抄：粗判只挡空输入和明显不是回调的东西，
 * 解析失败以后端返回的 stage=parse 为准。
 */
export function looksLikeCallback(text: string): boolean {
  const s = text.trim()
  if (!s) return false
  return s.includes('code=') || (!/\s/.test(s) && s.length > 20)
}

/**
 * 认证类异常：即将 / 已经过期、登录失败、或 critical 且有 OAuth 错误。端口不通这类 critical
 * 不算 —— 重新认证救不了进程挂掉。老后端不发 auth_days_left，按「未记录」处理。
 */
export function hasAuthProblem(h: DavMailHealthData): boolean {
  return (
    authExpiryLevel(h.auth_days_left ?? null) !== null ||
    h.imap_login_ok === false ||
    (h.level === 'critical' && !!h.last_oauth_error)
  )
}

/** 认证已经失效、新邮件收不进来。只是快到期（哪怕端口恰好也不通）、偶尔一次登录失败
 *  （level 还没到 critical）、登录探测仍然正常的都不算。 */
export function isAuthExpired(h: DavMailHealthData): boolean {
  return (
    h.level === 'critical' &&
    h.imap_login_ok !== true &&
    (h.imap_login_ok === false ||
      !!h.last_oauth_error ||
      authExpiryLevel(h.auth_days_left ?? null) === 'critical')
  )
}

/** 剩余毫秒 → `m:ss`。 */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

/** 后端给的 ISO 时间（UTC）→ 本地时区、本地化的「月日 时:分」，不是今年时带年份。
 *  空值或解析不了时返回 null。悬停说明用，正文仍用相对时间。 */
export function formatAuthTime(
  iso: string | null | undefined,
  locale: string,
  now: Date = new Date()
): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleString(locale, {
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

/** 登录到期的一句话（`auth_days_left`：负数 = 已过期，null = 没有交互认证记录）。 */
export function authExpiryLabel(t: TFunction, daysLeft: number | null | undefined): string {
  if (daysLeft == null) return t('davmailReauth.expiry.unrecorded')
  if (daysLeft <= 0) return t('davmailReauth.expiry.expired')
  if (daysLeft < 1) return t('davmailReauth.expiry.lessThanDay')
  // 向下取整，与 watchdog 通知标题（`_format_days_left`）同一口径：提醒宁可说少一天。
  return t('davmailReauth.expiry.daysLeft', { days: Math.floor(daysLeft) })
}
