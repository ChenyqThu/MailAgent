// 「系统健康」的每一项：叫什么、现在是什么值、要不要处理、点了去哪。
//
// 入选只有一条标准：它能直接回答「现在要不要动手」。邮件总数这类不触发行动的数字不放。
//
// 数据全部沿用已有的 query key，和两个运维页共用一份缓存，不多发请求。只在运维这个主菜单打开时
// 挂载，别处不轮询。

import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { useAgentPendingCount, useCustomAgentsEnabled } from '@shared/components/agents/hooks'
import { hasAuthProblem } from '@shared/components/davmail/reauthUi'
import { useTeamsEnabled, useTeamsStatus } from '@shared/components/teams/hooks'
import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'
import type { KanbanFocus, LlmDashboardFocus } from '@shared/router-instance'

import { davmailHealth, teamsHealth, type HealthTone } from './channelHealth'

export type HealthTarget =
  | { to: '/admin/kanban'; focus: KanbanFocus }
  | { to: '/admin/llm'; focus: LlmDashboardFocus }
  | { to: '/today' }

export interface HealthItem {
  key: string
  label: string
  value: string
  tone: HealthTone
  /** 悬停或键盘聚焦时的补充：口径、期望值、为什么需要处理。 */
  hint?: string
  target?: HealthTarget
  /** 需要处理时，点开直接弹出这条通道的重新登录。 */
  reauth?: 'davmail' | 'teams'
}

export function needsAttention(item: HealthItem): boolean {
  return item.tone === 'fail' || item.tone === 'warn'
}

const kanban = (focus: KanbanFocus): HealthTarget => ({ to: '/admin/kanban', focus })

/** 后台只给等待时长的分布，最久的那一档从长到短找第一个不为 0 的。 */
function oldestPendingBucket(buckets: Record<string, number> | undefined): {
  key: string | null
  tone: HealthTone
} {
  if (!buckets) return { key: null, tone: 'ok' }
  if ((buckets['gt_30m'] ?? 0) > 0) return { key: 'gt_30m', tone: 'fail' }
  if ((buckets['lt_30m'] ?? 0) > 0) return { key: 'lt_30m', tone: 'warn' }
  if ((buckets['lt_5m'] ?? 0) > 0) return { key: 'lt_5m', tone: 'ok' }
  if ((buckets['lt_1m'] ?? 0) > 0) return { key: 'lt_1m', tone: 'ok' }
  return { key: null, tone: 'ok' }
}

export function useSystemHealth(): HealthItem[] {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const customAgentsEnabled = useCustomAgentsEnabled()
  const agentPending = useAgentPendingCount(customAgentsEnabled)
  const teamsEnabled = useTeamsEnabled()
  const teamsStatusQ = useTeamsStatus({
    enabled: teamsEnabled,
    refetchIntervalMs: teamsEnabled ? 30_000 : false
  })

  const healthQ = useQuery({
    queryKey: qk.admin.health(),
    queryFn: () => mailApi.admin.health(),
    staleTime: 10_000,
    refetchInterval: 30_000
  })
  const statsQ = useQuery({
    queryKey: qk.admin.stats(),
    queryFn: () => mailApi.admin.stats(),
    staleTime: 10_000,
    refetchInterval: 30_000
  })
  const davmailQ = useQuery({
    queryKey: qk.admin.davmailHealth(),
    queryFn: () => mailApi.admin.davmailHealth(),
    staleTime: 10_000,
    refetchInterval: 30_000
  })
  const alertsQ = useQuery({
    queryKey: qk.admin.systemAlerts(),
    queryFn: () => mailApi.admin.systemAlerts(),
    staleTime: 10_000,
    refetchInterval: 30_000
  })
  // 需要人工补推的数量不按时间窗口算，用 7 天的 key 只是为了和 AI 用量页的默认范围共用缓存。
  const kosQ = useQuery({
    queryKey: qk.kos.statsDays(7),
    queryFn: () => mailApi.kos.stats(7),
    staleTime: 30_000,
    refetchInterval: 60_000
  })

  /** 还没有值时：在读显示「—」，读失败说没读到。 */
  const missing = (loading: boolean): string => (loading ? '—' : t('admin.healthRow.readFailed'))

  const items: HealthItem[] = []

  // 拿不到响应就是后台服务没起来。
  const backendState = healthQ.isError
    ? 'unreachable'
    : healthQ.data
      ? healthQ.data.db_accessible
        ? 'up'
        : 'dbDown'
      : null
  items.push({
    key: 'backend',
    label: t('admin.healthRow.backend'),
    value: backendState === null ? '—' : t(`admin.healthRow.${backendState}`),
    tone: backendState === null ? 'unknown' : backendState === 'up' ? 'ok' : 'fail',
    hint:
      backendState === 'unreachable'
        ? t('admin.healthRow.reason.backendDown')
        : backendState === 'dbDown'
          ? t('admin.healthRow.reason.dbUnreadable')
          : undefined,
    target: kanban('database')
  })

  // 版本对不上说明装了新版但没跑迁移（或反过来），后面的数字都可疑；缺表也一样。
  if (healthQ.data) {
    const { db_version: cur, db_accessible: readable, tables_missing: missingTables } = healthQ.data
    const hint = [t('admin.dbVersionExpected', { version: healthQ.data.db_version_expected })]
    if (readable && missingTables.length > 0) {
      hint.push(t('admin.missingTables', { n: missingTables.length }))
    }
    items.push({
      key: 'db-version',
      label: t('admin.healthRow.dbVersion'),
      value: cur == null ? '—' : `v${cur}`,
      tone: healthQ.data.schema_ok ? 'ok' : readable ? 'warn' : 'unknown',
      hint: hint.join(t('admin.healthRow.reasonSeparator')),
      target: kanban('database')
    })
  }

  if (davmailQ.data?.enabled) {
    const { tone, label, detail } = davmailHealth(t, davmailQ.data)
    items.push({
      key: 'davmail',
      label: t('admin.healthRow.davmailLabel'),
      value: label,
      tone,
      hint: detail,
      target: kanban('davmail'),
      reauth: hasAuthProblem(davmailQ.data) ? 'davmail' : undefined
    })
  }

  if (teamsEnabled && teamsStatusQ.data) {
    const ts = teamsStatusQ.data
    const { tone, label, detail } = teamsHealth(t, {
      authState: String(ts.authState ?? 'AUTH_REQUIRED').toUpperCase(),
      authDaysLeft: ts.authDaysLeft ?? null,
      connected: ts.connected,
      syncPaused: ts.syncPaused,
      circuitState: ts.circuitState
    })
    items.push({
      key: 'teams',
      label: t('admin.healthRow.teamsLabel'),
      value: label,
      tone,
      hint: detail,
      target: kanban('teams'),
      reauth: 'teams'
    })
  }

  // 后台按状态分组计数，某个状态一条都没有时整个键不出现，所以缺键就是 0。
  const syncCounts = statsQ.data?.sync_store?.by_status
  const deadLetters = syncCounts ? (syncCounts['dead_letter'] ?? 0) : null
  items.push({
    key: 'dead-letter',
    label: t('admin.healthRow.deadLetter'),
    value: deadLetters == null ? missing(statsQ.isPending) : String(deadLetters),
    tone: deadLetters == null ? 'unknown' : deadLetters > 0 ? 'fail' : 'ok',
    target: kanban('deadLetter')
  })

  // 只给条数看不出严重性：3 条卡了半小时比 30 条刚进队列糟得多。
  const outbox = statsQ.data?.outbox
  const pending = outbox && outbox._source !== 'error' ? (outbox.by_status?.['pending'] ?? 0) : null
  const oldest = oldestPendingBucket(outbox?.age_buckets)
  items.push({
    key: 'outbox',
    label: t('admin.healthRow.outbox'),
    value:
      pending == null
        ? missing(statsQ.isPending)
        : oldest.key
          ? t('admin.healthRow.outboxValue', { n: pending, age: oldest.key })
          : String(pending),
    tone: pending == null ? 'unknown' : pending === 0 ? 'ok' : oldest.tone,
    hint: t('admin.healthRow.outboxHint'),
    target: kanban('outbox')
  })

  // 没开入库的机器不出现这一项。
  const kosGate = kosQ.data ? (kosQ.data.gate ?? (kosQ.data.enabled ? 'active' : 'flag_off')) : null
  if (kosGate === 'active') {
    const dead = kosQ.data?.dead_count ?? 0
    items.push({
      key: 'kos-dead',
      label: t('admin.healthRow.kosDead'),
      value: dead > 0 ? t('admin.healthRow.kosDeadValue', { n: dead }) : '0',
      tone: dead > 0 ? 'warn' : 'ok',
      hint: t('admin.healthRow.kosDeadHint'),
      target: { to: '/admin/llm', focus: 'kos' }
    })
  } else if (kosGate === null && kosQ.isError) {
    // 读失败时不知道入库开没开，但不能让这一项无声消失。
    items.push({
      key: 'kos-dead',
      label: t('admin.healthRow.kosDead'),
      value: t('admin.healthRow.readFailed'),
      tone: 'warn',
      hint: t('admin.healthRow.kosReadFailedHint'),
      target: { to: '/admin/llm', focus: 'kos' }
    })
  }

  if (customAgentsEnabled) {
    items.push({
      key: 'agent-pending',
      label: t('admin.healthRow.agentPending'),
      value: String(agentPending.total),
      tone: agentPending.total > 0 ? 'warn' : 'ok',
      target: { to: '/today' }
    })
  }

  // 系统告警目前都由 DavMail 的健康快照合成（admin.py 的 system-alerts），所以去处是 DavMail。
  const critical = alertsQ.data?.critical_count ?? null
  items.push({
    key: 'alerts',
    label: t('admin.healthRow.alerts'),
    value: critical == null ? missing(alertsQ.isPending) : String(critical),
    tone: critical == null ? 'unknown' : critical > 0 ? 'fail' : 'ok',
    target: critical || davmailQ.data?.enabled ? kanban('davmail') : undefined,
    reauth: davmailQ.data && hasAuthProblem(davmailQ.data) ? 'davmail' : undefined
  })

  return items
}
