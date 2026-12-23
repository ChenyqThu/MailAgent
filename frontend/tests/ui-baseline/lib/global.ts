// 通知、反馈、横幅和浏览器登录数据的造数：都改在响应上，不进数据库。
import type { Page } from '@playwright/test'

import type { NotificationItem } from '../../../src/shared/api/types/notifications'
import { NOW_MS } from './constants'
import { desktop, returns } from './desktop'
import { patch } from './patch'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const LONG_TITLE =
  'Release readiness review found three open dependencies that need an owner before Thursday'
const LONG_BODY =
  '这一段故意写得很长，用来看两行截断。The pricing copy, the onboarding checklist and the partner briefing are all waiting for a second pass, and the support team asked for one more day.'

let nextId = 9000
const notice = (
  category: NotificationItem['category'],
  title: string,
  ago: number,
  extra: Partial<NotificationItem> = {}
): NotificationItem => ({
  id: nextId++,
  category,
  source: 'sample',
  severity: 'info',
  state: 'open',
  title,
  body: 'Sample notification body.',
  payload: null,
  recurrenceNo: 1,
  firstCreatedAt: NOW_MS - ago,
  lastEventAt: NOW_MS - ago,
  readAt: null,
  snoozedUntil: null,
  resolvedAt: null,
  dismissedAt: null,
  ...extra
})

const OPEN: NotificationItem[] = [
  notice('action_required', 'Mail sign-in needs attention', 3 * MINUTE, {
    severity: 'critical',
    recurrenceNo: 3
  }),
  notice('action_required', 'Design review starts in 15 minutes', 12 * MINUTE, {
    payload: {
      actions: [
        { id: 'join_meeting', label: '加入会议', url: 'https://example.com/meet' },
        { id: 'snooze_1h', label: '1 小时后提醒' }
      ]
    }
  }),
  notice('reviews', 'A matter proposal is waiting for review', 2 * HOUR),
  notice('results', LONG_TITLE, 5 * HOUR, { body: LONG_BODY, recurrenceNo: 12 }),
  notice('results', 'Release helper finished', DAY + HOUR, { readAt: NOW_MS - DAY }),
  notice('system', 'Sync was slow this morning', DAY + 3 * HOUR, { severity: 'warn' }),
  notice('system', 'An update is ready to install', 4 * DAY, { readAt: NOW_MS - DAY, body: '' })
]

const RESOLVED: NotificationItem[] = [
  notice('reviews', 'A matter proposal is waiting for review', 6 * HOUR, {
    state: 'resolved',
    resolvedAt: NOW_MS - 2 * HOUR
  }),
  notice('system', 'Sync was slow this morning', 3 * DAY, {
    state: 'resolved',
    severity: 'warn',
    resolvedAt: NOW_MS - DAY - HOUR
  })
]

const COUNTS = {
  total: 5,
  byCategory: { action_required: 2, reviews: 1, results: 1, system: 1 },
  bySeverity: { info: 3, warn: 1, critical: 1 },
  openByCategory: { action_required: 2, reviews: 1, results: 2, system: 2 }
}

export async function notifications(page: Page, options: { empty?: boolean } = {}): Promise<void> {
  await patch(page, '/api/notifications', (data: NotificationItem[], url) => {
    const items = url.searchParams.get('state') === 'resolved' ? RESOLVED : OPEN
    data.splice(0, data.length, ...(options.empty ? [] : items))
  })
  await patch(page, '/api/notifications/unread-count', (data) => {
    if (!options.empty) return Object.assign(data, COUNTS)
    const zero = (axis: Record<string, number>): Record<string, number> =>
      Object.fromEntries(Object.keys(axis).map((key) => [key, 0]))
    Object.assign(data, {
      total: 0,
      byCategory: zero(COUNTS.byCategory),
      bySeverity: zero(COUNTS.bySeverity),
      openByCategory: zero(COUNTS.openByCategory)
    })
  })
}

/** 反馈只在桌面版有。submit 和 diagnostics 传表达式，能写成一直不返回或失败。 */
export async function feedback(
  page: Page,
  options: { submit?: string; diagnostics?: string } = {}
): Promise<void> {
  await desktop(page, {
    api: {
      feedback: {
        context: returns('v0.0.0 · macOS 15 · 设置'),
        diagnostics:
          options.diagnostics ??
          returns({ path: '/tmp/sample.zip', name: 'sample.zip', bytes: 2_411_724 }),
        submit: options.submit ?? returns({ submissionBlockId: 'FB-2041' }),
        recent: returns([]),
        openForm: 'async () => undefined'
      }
    }
  })
}

export async function updater(page: Page, mode: 'install' | 'notify'): Promise<void> {
  await desktop(page, {
    api: {
      updater: {
        status: returns({
          state: mode === 'install' ? 'downloaded' : 'available',
          enabled: mode === 'install',
          currentVersion: '1.0.0',
          latestVersion: '1.1.0',
          downloadPercent: null,
          message: null,
          updatedAt: NOW_MS
        })
      }
    }
  })
}

const STORED = [
  { domain: 'docs.example.com', count: 12 },
  { domain: 'tracker.example.com', count: 4 },
  { domain: 'a-very-long-subdomain-used-to-check-truncation.internal-tools.example.com', count: 1 }
]
const IMPORTABLE = [
  { domain: 'docs.example.com', count: 12, sensitive: false },
  { domain: 'tracker.example.com', count: 4, sensitive: false },
  { domain: 'bank.example.com', count: 6, sensitive: true },
  {
    domain: 'a-very-long-subdomain-used-to-check-truncation.internal-tools.example.com',
    count: 1,
    sensitive: false
  }
]

/** 内置浏览器里的登录数据。stored、importable 传表达式。 */
export async function cookies(
  page: Page,
  options: { stored?: string; importable?: string } = {}
): Promise<void> {
  await desktop(page, {
    api: {
      connector: {
        managedCookieDomains: options.stored ?? returns({ domains: STORED, total_cookies: 17 }),
        clearManagedCookies: returns({ cleared: 4 }),
        chromeProfiles: returns({
          profiles: [
            { profile_id: 'Default', name: 'Sample', user_name: '', has_cookies: true },
            { profile_id: 'Work', name: 'Work', user_name: 'me@example.com', has_cookies: true }
          ]
        }),
        chromeCookieDomains:
          options.importable ??
          returns({ profile_id: 'Default', domains: IMPORTABLE, total_cookies: 23 }),
        importChromeCookies: returns({
          ok: true,
          profile_id: 'Default',
          matched: 17,
          imported: 17,
          skipped: 0
        })
      }
    }
  })
}
