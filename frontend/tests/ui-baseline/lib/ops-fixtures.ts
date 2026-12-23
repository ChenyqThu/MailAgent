// 运维页的状态造数：同步状态与 AI 用量两页里，造数脚本造不出的积压、失败和告警。
// 全部内容都是虚构的。改响应用的函数要在 open() 之前调。
import type { Page } from '@playwright/test'

import { NOW_MS } from './constants'
import { patch } from './patch'
import { DAY_S, HOUR_MS, NOW_S, env, reply, teamsStatus } from './settings-fixtures'

const isoAgo = (hours: number): string => new Date(NOW_MS - hours * HOUR_MS).toISOString()
const day = (ago: number): string => isoAgo(ago * 24).slice(0, 10)

/** DavMail 健康快照。页面每次打开时读 over 的当前值，改完重开就换一种状态。 */
export function davmail(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    enabled: true,
    level: 'ok',
    last_probe_at: isoAgo(0.02),
    imap_reachable: true,
    smtp_reachable: true,
    consecutive_imap_failures: 0,
    consecutive_smtp_failures: 0,
    imap_login_ok: true,
    consecutive_login_failures: 0,
    login_fail_threshold: 3,
    token_age_days: 4,
    token_mtime_iso: isoAgo(2),
    auth_expires_at: isoAgo(-24 * 40),
    auth_days_left: 40,
    throttle_events_5min: 0,
    last_oauth_error: null,
    last_oauth_error_at: null,
    uid_backfill_paused: false,
    ...over
  }
}

export const DAVMAIL_STATES = {
  'sync-davmail-ok': davmail(),
  'sync-davmail-expiring': davmail({
    level: 'warning',
    auth_days_left: 2,
    auth_expires_at: isoAgo(-48),
    token_age_days: 28
  }),
  'sync-davmail-throttled': davmail({
    level: 'warning',
    throttle_events_5min: 5,
    uid_backfill_paused: true
  })
}

export async function usesDavMail(page: Page): Promise<void> {
  await env(page, { MAILAGENT_BACKEND: 'davmail' })
}

/** 没写进 Notion 的邮件、回写队列积压、趋势图、DavMail 要重新认证、Teams 要重新登录并被限流。 */
export async function syncTrouble(page: Page): Promise<void> {
  await usesDavMail(page)
  await patch(page, '/api/admin/stats', (data) => {
    Object.assign(data.sync_store, {
      by_status: { synced: 68, pending: 4, fetch_failed: 2, dead_letter: 3 },
      failure_queue: 5,
      last_max_row_id: 4821
    })
    data.outbox = {
      total: 64,
      by_status: { pending: 12, processing: 2, done: 45, failed: 4, dead_letter: 1 },
      by_target: { mailapp: 6, notion: 12 },
      age_buckets: { lt_1m: 3, lt_5m: 4, lt_30m: 2, gt_30m: 3 },
      _source: 'live_query'
    }
    data.v4_rollout = {
      from_sqlite_hit: 1280,
      fallback_miss: 14,
      fallback_error: 3,
      route_latency_p99_ms: 41.6,
      body_miss_internal_ids: [4101, 4102],
      window_seconds: 60,
      trend: Array.from({ length: 12 }, (_, i) => ({
        bucket_start: NOW_S - (11 - i) * 3600,
        p99_ms: 18 + ((i * 7) % 23),
        fallback_pct: (i * 3) % 5,
        samples: 40 + i
      })),
      trend_hours: 24,
      _staleness_seconds: 12,
      _source: 'live_query'
    }
  })
  await reply(
    page,
    '/api/admin/dead-letter',
    [
      ['Quarterly budget review', 'ava@example.com', 'E_NOTION_RATE_LIMIT: 429 rate limited'],
      ['Vendor contract renewal', 'ben@example.com', 'E_NOTION_VALIDATION: body too long'],
      ['Launch checklist', 'cara@example.com', 'connect ETIMEDOUT']
    ].map(([subject, sender, sync_error], i) => ({
      internal_id: 4101 + i,
      mailbox: '收件箱',
      subject,
      sender,
      date_received: isoAgo(48 + i),
      retry_count: 5,
      sync_status: 'dead_letter',
      sync_error,
      updated_at: NOW_S - (i + 1) * 3600
    }))
  )
  await reply(
    page,
    '/api/admin/davmail-health',
    davmail({
      level: 'critical',
      imap_login_ok: false,
      consecutive_login_failures: 4,
      auth_days_left: 0,
      auth_expires_at: isoAgo(1),
      last_oauth_error: 'invalid_grant: refresh token expired',
      last_oauth_error_at: isoAgo(1)
    })
  )
  await reply(page, '/api/admin/system-alerts', {
    alerts: [
      {
        level: 'critical',
        source: 'davmail',
        title: 'DavMail sign-in expired',
        message: 'Sign in again to resume sync.',
        ts: isoAgo(1)
      }
    ],
    critical_count: 1,
    warning_count: 0,
    generated_at: isoAgo(0)
  })
  await teamsStatus(page, {
    connected: false,
    authState: 'REAUTH_REQUIRED',
    circuitState: 'OPEN',
    authDaysLeft: 0,
    queueDepth: { p0: 2, p1: 5, p2: 11 }
  })
}

const LLM_STATS = {
  total: 128,
  by_status: { success: 103, failed: 14, gave_up: 6, skipped: 3, pending: 2 },
  days: 7,
  since_ts: NOW_S - 7 * DAY_S,
  cost: {
    input_tokens: 1_840_000,
    output_tokens: 212_000,
    cache_creation_input_tokens: 96_000,
    cache_read_input_tokens: 720_000,
    cache_hit_rate_pct: 27.1,
    avg_latency_ms: 4320,
    success_rows: 103
  },
  by_model: [
    { model: 'sample-large', rows: 71, input_tokens: 1_300_000, output_tokens: 150_000 },
    { model: 'sample-small', rows: 57, input_tokens: 540_000, output_tokens: 62_000 }
  ].map((row) => ({
    ...row,
    cache_creation_input_tokens: 48_000,
    cache_read_input_tokens: 360_000,
    avg_latency_ms: 3900
  }))
}

const KOS_ACTIVE = {
  enabled: true,
  gate: 'active',
  missing_keys: [],
  days: 7,
  since_ts: NOW_S - 7 * DAY_S,
  total: 96,
  total_all: 2400,
  by_status: { pushed: 81, failed: 7, dead: 3, skipped: 4, pending: 1 },
  by_status_all: { pushed: 2350, failed: 7, dead: 3, skipped: 39, pending: 1 },
  by_error_code: { E_KOS_NETWORK: 6, E_KOS_AUTH: 3, E_KOS_PAYLOAD: 1 },
  pending_retry: 7,
  dead_count: 3,
  unledgered_recent: 2,
  last_success_ts: NOW_S - 5400,
  health: { ok: false, checked_at: NOW_S - 300, detail: 'connection refused' },
  daily: Array.from({ length: 7 }, (_, i) => ({
    date: day(6 - i),
    pushed: 8 + ((i * 5) % 9),
    failed: i % 3
  })),
  _source: 'live_query'
}

export const KOS_MISSING = {
  ...KOS_ACTIVE,
  enabled: false,
  gate: 'missing_credentials',
  missing_keys: ['KOS_MCP_BASE', 'MAILAGENT_BULK_CLIENT_ID']
}

/** 有失败的处理分布、知识大脑入库有失败和错误码、用量日志有成功和失败的记录。 */
export async function usageTrouble(page: Page): Promise<void> {
  await reply(page, '/api/llm/stats', LLM_STATS)
  await reply(page, '/api/kos/stats', KOS_ACTIVE)
  await patch(page, '/api/llm/providers/usage', (data) => {
    data.probeLogs = [
      { ok: true, statusCode: 200, errorCode: null, message: null },
      { ok: false, statusCode: 401, errorCode: 'E_AUTH', message: 'invalid api key' },
      { ok: false, statusCode: null, errorCode: 'E_NETWORK', message: 'connection timed out' }
    ].map((log, i) => ({
      ...log,
      id: i + 1,
      providerId: 'lab-gateway',
      protocol: 'openai',
      model: 'sample-large',
      kind: 'probe',
      latencyMs: 420 + i * 900,
      createdAt: NOW_MS - (i + 1) * HOUR_MS
    }))
  })
}

export function selftest(reasons: string[]): Record<string, unknown> {
  return {
    healthy: reasons.length === 0,
    reasons,
    api_base: reasons.length === 0 ? 'https://llm.example.com' : '',
    primary_model: 'sample-large',
    fallback_chain: ['sample-small'],
    llm_agent_enabled: true
  }
}

export async function teamsHealthy(page: Page): Promise<void> {
  await teamsStatus(page, { authDaysLeft: 40, lastSyncAtMs: NOW_MS - 120_000 })
}
