// Phase 3 & Dogfood Redesign — macOS Menu Bar Popover 微面板（?tray=1 独立轻窗入口）。
// 回归 MailAgent 核心定位（邮件 · 日程 · 待办 · AI 速记）：
//   1. 顶部 AI 速记框（回车直接开 AI 会话并预填指令）+ 写新邮件 + 开主窗
//   2. 条件出现的「下一场日程」紧凑横条（无日程自动隐藏）
//   3. [ 待回复邮件 N | 未读通知 M ] 原生分段切换 + 去边框悬停高亮行
//   4. 极简同步状态底栏（刷新 / 通知设置 / 退出）

import '@shared/i18n'
import type { TFunction } from 'i18next'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Power } from 'lucide-react'

import { ElectronApi } from '@shared/api/ElectronApi'
import { createNotificationsApi } from '@shared/api/notifications'
import type { DavMailHealthData, TodayData } from '@shared/api/types'
import type { NotificationItem } from '@shared/api/types/notifications'
import { eventStartMs } from '@shared/components/calendar/lib/eventDays'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import {
  ArrowRightIcon,
  BellIcon,
  Calendar,
  CircleAlert,
  ExternalLinkIcon,
  InboxIcon,
  RefreshCwIcon,
  SettingsIcon,
  Sparkles,
  SquarePenIcon
} from '@shared/components/icons'
import { parseNotificationActions } from '@shared/components/notifications/navigation'
import { NotificationIcon } from '@shared/components/notifications/NotificationIcon'
import { replyWhyText } from '@shared/components/today/todaySections'
import { resolveApiBaseUrl } from '@shared/components/settings/custom-ai/shared'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { ListRow } from '@shared/components/ui/ListRow'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { cn } from '@shared/lib/cn'
import {
  deferCommit,
  flushDeferredCommits,
  useDeferredHidden,
  type DeferredCommitHandle
} from '@shared/lib/deferredCommit'
import { describeError } from '@shared/lib/describeError'
import { bootAppearance } from '@shared/state/appearance'

import { parseTrayOpenedFocus } from './trayActions'
import { TrayIconButton } from './TrayIconButton'
import type { TrayFocusRequest } from './TrayNeedsMe'
import { TraySegmentSwitch, type TraySegment } from './TraySegmentSwitch'

const TRAY_SNOOZE_HIDE_SCOPE = 'tray-notification'
const SNOOZE_1H_MS = 3_600_000

type TrayAction =
  | { kind: 'openMain' }
  | { kind: 'newChat'; prompt?: string }
  | { kind: 'composeEmail' }
  | { kind: 'openToday' }
  | { kind: 'openCalendarToday' }
  | { kind: 'openSettings'; tab?: string }
  | { kind: 'openEmail'; emailId: number }
  | {
      kind: 'openNotification'
      id?: number
      payload: Record<string, unknown> | null
      action?: Record<string, unknown> | null
    }
  | { kind: 'quitApp' }

interface TraySnapshot {
  /** 第一份快照回来之前为 false：这时列表是「还没读」，不是「没有」。 */
  fetched: boolean
  health: DavMailHealthData | null
  healthFailed: boolean
  notifications: NotificationItem[]
  /** 最近一次读取失败的原因；读到了就清掉。 */
  notificationsError: { error: unknown } | null
  today: TodayData | null
  todayError: { error: unknown } | null
}

const EMPTY_SNAPSHOT: TraySnapshot = {
  fetched: false,
  health: null,
  healthFailed: false,
  notifications: [],
  notificationsError: null,
  today: null,
  todayError: null
}

function sendTrayAction(action: TrayAction): void {
  const ipc = (
    window as unknown as {
      electron?: { ipcRenderer?: { invoke(ch: string, arg: unknown): Promise<unknown> } }
    }
  ).electron?.ipcRenderer
  void ipc?.invoke('tray:action', action)
}

/** 连接正常和还没读到时只写文字，出问题才给颜色。 */
function healthTone(level: DavMailHealthData['level'] | undefined): StatusTextTone {
  return level === 'warning' ? 'warn' : level === 'critical' ? 'fail' : 'neutral'
}

function formatWaitAge(ms: number, t: TFunction): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const mins = Math.floor(ms / 60_000)
  if (mins < 1) return t('tray.age.underMinute')
  if (mins < 60) return t('tray.age.minutes', { n: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return t('tray.age.hours', { n: hours })
  return t('tray.age.days', { n: Math.floor(hours / 24) })
}

function formatCountdown(deltaMs: number, t: TFunction): string | null {
  if (!Number.isFinite(deltaMs) || deltaMs <= 0) return null
  const mins = Math.ceil(deltaMs / 60_000)
  if (mins < 60) return t('tray.countdown.minutes', { m: mins })
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  return remMins > 0
    ? t('tray.countdown.hoursMinutes', { h: hours, m: remMins })
    : t('tray.countdown.hours', { h: hours })
}

function feedLabel(name: string, count: number): React.ReactElement {
  return (
    <>
      {name}
      {count > 0 && <span className="tabular-nums text-ink-fg-2">{count}</span>}
    </>
  )
}

interface TrayPopoverAppProps {
  /** 给了就在顶部出现「需要我」「动态」两段，缺省停在「需要我」；不给时只有原有内容 */
  renderNeedsMe?: (ctx: {
    focusRequest: TrayFocusRequest
    onOpenMain: () => void
  }) => React.ReactNode
  /** 点刷新、每次弹窗打开时调用，让「需要我」分段重新取数 */
  onRefresh?: () => void
}

export default function TrayPopoverApp({
  renderNeedsMe,
  onRefresh
}: TrayPopoverAppProps = {}): React.ReactElement {
  const { t } = useTranslation()
  const [segment, setSegment] = React.useState<TraySegment>('needs-me')
  const [focusRequest, setFocusRequest] = React.useState<TrayFocusRequest>({
    target: 'deck',
    seq: 0
  })
  const onRefreshRef = React.useRef(onRefresh)
  React.useEffect((): void => {
    onRefreshRef.current = onRefresh
  })
  const showNeedsMe = renderNeedsMe !== undefined && segment === 'needs-me'
  const [loading, setLoading] = React.useState(true)
  const [promptText, setPromptText] = React.useState('')
  const [feed, setFeed] = React.useState<'replies' | 'notifications'>('replies')
  const userPickedFeedRef = React.useRef(false)
  const [nowMs, setNowMs] = React.useState(() => Date.now())
  const [snapshot, setSnapshot] = React.useState<TraySnapshot>(EMPTY_SNAPSHOT)
  const snapshotRef = React.useRef<TraySnapshot>(EMPTY_SNAPSHOT)
  const [snoozeError, setSnoozeError] = React.useState<{ id: number; message: string } | null>(null)
  // 还在撤销窗口里的那次「稍后提醒」；底部的撤销条跟着它。
  const [pendingSnooze, setPendingSnooze] = React.useState<DeferredCommitHandle | null>(null)
  const pendingSnoozeRef = React.useRef<DeferredCommitHandle | null>(null)
  const snoozeHidden = useDeferredHidden(TRAY_SNOOZE_HIDE_SCOPE)

  const mailApi = React.useMemo(() => new ElectronApi(), [])
  const notificationsApi = React.useMemo(() => createNotificationsApi(resolveApiBaseUrl()), [])

  React.useEffect((): void => {
    bootAppearance()
  }, [])

  const fetchSnapshot = React.useCallback(async (): Promise<void> => {
    try {
      const [healthRes, notifRes, todayRes] = await Promise.allSettled([
        mailApi.admin.davmailHealth(),
        notificationsApi.list({ state: 'open', unreadOnly: true, limit: 8 }),
        mailApi.today.get({ replyLimit: 8 })
      ])
      // 读失败的一路保留上次读到的内容，只记下失败；界面据此区分「没有」和「没读到」。
      const prev = snapshotRef.current
      const next: TraySnapshot = {
        fetched: true,
        health: healthRes.status === 'fulfilled' ? healthRes.value : prev.health,
        healthFailed: healthRes.status === 'rejected',
        notifications: notifRes.status === 'fulfilled' ? notifRes.value.items : prev.notifications,
        notificationsError: notifRes.status === 'rejected' ? { error: notifRes.reason } : null,
        today: todayRes.status === 'fulfilled' ? todayRes.value : prev.today,
        todayError: todayRes.status === 'rejected' ? { error: todayRes.reason } : null
      }
      snapshotRef.current = next
      setSnapshot(next)
      setSnoozeError(null)
      setNowMs(Date.now())
      if (!userPickedFeedRef.current) {
        const replyLen = next.today?.reply.length ?? 0
        setFeed(replyLen === 0 && next.notifications.length > 0 ? 'notifications' : 'replies')
      }
    } finally {
      setLoading(false)
    }
  }, [mailApi, notificationsApi])

  const loadSnapshot = React.useCallback((): void => {
    setLoading(true)
    void fetchSnapshot()
  }, [fetchSnapshot])

  React.useEffect((): (() => void) => {
    void fetchSnapshot()
    const ipc = (
      window as unknown as {
        electron?: {
          ipcRenderer?: {
            on(ch: string, fn: (...args: unknown[]) => void): (() => void) | void
            removeListener?(ch: string, fn: (...args: unknown[]) => void): void
          }
        }
      }
    ).electron?.ipcRenderer
    const handler = (...args: unknown[]): void => {
      userPickedFeedRef.current = false
      loadSnapshot()
      setSegment('needs-me')
      setFocusRequest((prev) => ({ target: parseTrayOpenedFocus(args), seq: prev.seq + 1 }))
      onRefreshRef.current?.()
    }
    const off = ipc?.on('tray:opened', handler)
    return (): void => {
      if (typeof off === 'function') off()
      else ipc?.removeListener?.('tray:opened', handler)
    }
  }, [fetchSnapshot, loadSnapshot])

  // 托盘窗口一收起（失焦即隐藏）就把撤销窗口里的写入提交掉：窗口不在眼前，撤销条也看不到了。
  React.useEffect((): (() => void) => {
    const onHidden = (): void => {
      if (document.visibilityState === 'hidden') flushDeferredCommits()
    }
    window.addEventListener('blur', flushDeferredCommits)
    document.addEventListener('visibilitychange', onHidden)
    window.addEventListener('pagehide', flushDeferredCommits)
    return (): void => {
      window.removeEventListener('blur', flushDeferredCommits)
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('pagehide', flushDeferredCommits)
    }
  }, [])

  const settlePendingSnooze = (handle: DeferredCommitHandle): void => {
    if (pendingSnoozeRef.current !== handle) return
    pendingSnoozeRef.current = null
    setPendingSnooze(null)
  }

  // 与通知中心一致：先从列表里拿掉、给撤销，窗口结束才写入；失败时行放回原处并说明。
  const snoozeUntil = (item: NotificationItem, until: number): void => {
    setSnoozeError(null)
    // 底部只有一条撤销条，上一次的先提交。
    void pendingSnoozeRef.current?.commitNow()
    const handle: DeferredCommitHandle = deferCommit({
      title: t('tray.snoozedHour'),
      hide: { scope: TRAY_SNOOZE_HIDE_SCOPE, ids: [item.id] },
      commit: async () => {
        settlePendingSnooze(handle)
        await notificationsApi.snooze(item.id, until)
        await fetchSnapshot()
      },
      undo: () => settlePendingSnooze(handle),
      onError: (err) =>
        setSnoozeError({
          id: item.id,
          message: t('tray.snoozeFailed', {
            defaultValue: '稍后提醒没设上。{reason}',
            reason: describeError(err, t).message
          })
        }),
      undoneTitle: false
    })
    pendingSnoozeRef.current = handle
    setPendingSnooze(handle)
  }

  const healthLabel =
    snapshot.health == null
      ? snapshot.healthFailed
        ? t('tray.health.failed', { defaultValue: '读不到邮件服务状态' })
        : t('tray.health.unknown', { defaultValue: '状态读取中' })
      : !snapshot.health.enabled
        ? t('tray.health.local', { defaultValue: '本地 Mail.app 模式' })
        : snapshot.health.level === 'ok'
          ? t('tray.health.ok', { defaultValue: '邮件服务连接正常' })
          : snapshot.health.level === 'warning'
            ? t('tray.health.warning', { defaultValue: '连接波动' })
            : snapshot.health.level === 'critical'
              ? t('tray.health.critical', { defaultValue: '需重新授权或检查' })
              : t('tray.health.unknown', { defaultValue: '状态未知' })

  const nextMeeting = snapshot.today?.nextHardPoint ?? null
  const nextMeetingStartMs = nextMeeting
    ? eventStartMs(nextMeeting.startIso, nextMeeting.allDay)
    : Number.NaN
  const nextMeetingTimeLabel =
    nextMeeting && Number.isFinite(nextMeetingStartMs)
      ? nextMeeting.allDay
        ? t('today.meet.allDay', { defaultValue: '全天' })
        : new Date(nextMeetingStartMs).toLocaleTimeString(undefined, {
            hour: '2-digit',
            minute: '2-digit'
          })
      : null
  const nextCountdown = Number.isFinite(nextMeetingStartMs)
    ? formatCountdown(nextMeetingStartMs - nowMs, t)
    : null

  const replies = snapshot.today?.reply ?? []
  const notifications = snapshot.notifications.filter((item) => !snoozeHidden.has(String(item.id)))
  const repliesFailed = snapshot.todayError != null && replies.length === 0
  const notificationsFailed = snapshot.notificationsError != null && notifications.length === 0

  const failedState = (title: string, error: unknown): React.ReactElement => (
    <EmptyState
      fill
      icon={<CircleAlert size={20} strokeWidth={1.75} className="text-fail" />}
      title={title}
      hint={describeError(error, t).message}
      action={
        <Button variant="secondary" size="sm" onClick={loadSnapshot}>
          {t('common.reload', { defaultValue: '重新加载' })}
        </Button>
      }
    />
  )

  const handleQuickPromptSubmit = (e: React.FormEvent<HTMLFormElement>): void => {
    e.preventDefault()
    const trimmed = promptText.trim()
    setPromptText('')
    sendTrayAction({ kind: 'newChat', prompt: trimmed || undefined })
  }

  const pickFeed = (next: 'replies' | 'notifications'): void => {
    userPickedFeedRef.current = true
    setFeed(next)
  }

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-ink-1/75 text-ink-fg select-none">
      {renderNeedsMe !== undefined && <TraySegmentSwitch value={segment} onChange={setSegment} />}

      {showNeedsMe ? (
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
          {renderNeedsMe({
            focusRequest,
            onOpenMain: (): void => sendTrayAction({ kind: 'openMain' })
          })}
        </div>
      ) : (
        <>
          {/* 1. 顶部速记栏：AI 指令输入框 + 写新邮件 + 打开主窗口 */}
          <header className="flex shrink-0 items-center gap-1 px-3 pt-2.5">
            <form onSubmit={handleQuickPromptSubmit} className="relative min-w-0 flex-1">
              <Sparkles
                size={15}
                strokeWidth={1.75}
                className="pointer-events-none absolute inset-y-0 left-2.5 my-auto text-ink-fg-2"
                aria-hidden="true"
              />
              <Input
                type="text"
                value={promptText}
                onChange={(e): void => setPromptText(e.target.value)}
                placeholder={t('tray.quickPromptPlaceholder', {
                  defaultValue: '让 AI 查信、总结或交办…'
                })}
                aria-label={t('tray.newChat', { defaultValue: '新建对话' })}
                className="pl-8"
              />
            </form>
            <TrayIconButton
              label={t('tray.composeEmail', { defaultValue: '写新邮件' })}
              onClick={(): void => sendTrayAction({ kind: 'composeEmail' })}
            >
              <SquarePenIcon size={16} />
            </TrayIconButton>
            <TrayIconButton
              label={t('tray.openApp', { defaultValue: '打开窗口' })}
              onClick={(): void => sendTrayAction({ kind: 'openMain' })}
            >
              <ExternalLinkIcon size={16} />
            </TrayIconButton>
          </header>

          {/* 2. 条件显示的「下一场日程」（无日程自动隐藏，不占空间） */}
          {nextMeeting && nextMeetingTimeLabel && (
            <button
              type="button"
              onClick={(): void => sendTrayAction({ kind: 'openCalendarToday' })}
              className="mx-3 mt-2.5 flex h-9 shrink-0 items-center gap-2 rounded-[var(--r-ctl)] bg-ink-fg/[0.05] px-2.5 text-left text-aux text-ink-fg transition-colors duration-fast hover:bg-ink-fg/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
            >
              <Calendar
                size={16}
                strokeWidth={1.75}
                className="shrink-0 text-ink-fg-2"
                aria-hidden="true"
              />
              <span className="shrink-0 font-semibold tabular-nums">{nextMeetingTimeLabel}</span>
              <span className="min-w-0 flex-1 truncate">
                {nextMeeting.title || t('today.meet.untitled', { defaultValue: '日程事件' })}
              </span>
              <span className="shrink-0 tabular-nums text-ink-fg-2">
                {nextCountdown ?? t('tray.nextUpStarted', { defaultValue: '进行中' })}
              </span>
            </button>
          )}

          {/* 3. 待回复邮件 / 未读通知 */}
          <div className="shrink-0 px-3 pb-1 pt-2.5">
            <SegmentedControl<'replies' | 'notifications'>
              value={feed}
              onChange={pickFeed}
              ariaLabel={t('tray.openToday', { defaultValue: '今日待办' })}
              options={[
                {
                  value: 'replies',
                  label: feedLabel(
                    t('tray.section.pendingReplies', { defaultValue: '待回复邮件' }),
                    replies.length
                  )
                },
                {
                  value: 'notifications',
                  label: feedLabel(
                    t('tray.section.notifications', { defaultValue: '未读通知' }),
                    notifications.length
                  )
                }
              ]}
            />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
            {!snapshot.fetched ? (
              <div role="status" className="px-4 py-2">
                <span className="sr-only">{t('tray.loading')}</span>
                <Skeleton rows={3} />
              </div>
            ) : feed === 'replies' ? (
              repliesFailed ? (
                failedState(
                  t('tray.repliesFailed', { defaultValue: '没能读取待回复邮件' }),
                  snapshot.todayError?.error
                )
              ) : replies.length === 0 ? (
                <EmptyState
                  fill
                  icon={<InboxIcon size={20} />}
                  title={
                    notifications.length === 0 && snapshot.notificationsError == null
                      ? t('tray.emptyAll', { defaultValue: '没有待回复的邮件，也没有未读提醒' })
                      : t('tray.emptyReplies', { defaultValue: '没有待回复的邮件' })
                  }
                />
              ) : (
                replies.map((item) => {
                  const why = replyWhyText(item, t)
                  return (
                    <ListRow
                      key={item.id}
                      title={item.meta || item.title}
                      meta={formatWaitAge(item.waitedMs, t) || undefined}
                      description={item.title}
                      onOpen={(): void =>
                        sendTrayAction({ kind: 'openEmail', emailId: item.link.internalId })
                      }
                    >
                      {why ? <span className="block truncate text-ink-fg-2">{why}</span> : null}
                    </ListRow>
                  )
                })
              )
            ) : notificationsFailed ? (
              failedState(
                t('tray.notificationsFailed', { defaultValue: '没能读取通知' }),
                snapshot.notificationsError?.error
              )
            ) : notifications.length === 0 ? (
              <EmptyState
                fill
                icon={<BellIcon size={20} />}
                title={t('tray.emptyNotifications', { defaultValue: '暂无未读提醒' })}
              />
            ) : (
              notifications.map((item) => {
                const actions = parseNotificationActions(item.payload)
                return (
                  <div key={item.id} className="[&:last-child_[data-row-line]]:hidden">
                    <ListRow
                      className={cn(actions.length > 0 && 'pb-1.5 [&>[data-row-line]]:hidden')}
                      leading={<NotificationIcon item={item} />}
                      title={item.title}
                      description={item.body || undefined}
                      onOpen={(): void =>
                        sendTrayAction({
                          kind: 'openNotification',
                          id: item.id,
                          payload: item.payload
                        })
                      }
                    />
                    {actions.length > 0 && (
                      // 左边和正文对齐：行内边距 16、图标槽 20、间隔 10。
                      <div className="relative flex flex-wrap items-center gap-1.5 pb-3 pl-[46px] pr-4">
                        {actions.map((act, idx) => (
                          <Button
                            key={`${act.id}-${idx}`}
                            variant="secondary"
                            size="sm"
                            onClick={(): void => {
                              if (act.id === 'snooze_1h') {
                                snoozeUntil(item, Date.now() + SNOOZE_1H_MS)
                                return
                              }
                              sendTrayAction({
                                kind: 'openNotification',
                                id: item.id,
                                payload: item.payload,
                                action: act as unknown as Record<string, unknown>
                              })
                            }}
                          >
                            {act.label}
                          </Button>
                        ))}
                        <span
                          aria-hidden
                          data-row-line=""
                          className="pointer-events-none absolute bottom-0 left-[46px] right-4 h-px bg-[var(--hairline)]"
                        />
                      </div>
                    )}
                    {snoozeError?.id === item.id && (
                      <p role="alert" className="pb-2.5 pl-[46px] pr-4 text-aux text-fail">
                        {snoozeError.message}
                      </p>
                    )}
                  </div>
                )
              })
            )}
          </div>

          {pendingSnooze && (
            <div
              role="status"
              className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--hairline)] py-1 pl-4 pr-2 text-aux"
            >
              <span className="truncate text-ink-fg">{t('tray.snoozedHour')}</span>
              <Button variant="ghost" size="sm" onClick={(): void => pendingSnooze.undo()}>
                {t('common.undo')}
              </Button>
            </div>
          )}

          <div className="flex shrink-0 items-center justify-end px-2 pb-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={(): void => sendTrayAction({ kind: 'openToday' })}
            >
              {t('tray.viewAllToday', { defaultValue: '查看今日全部待办' })}
              <ArrowRightIcon size={16} />
            </Button>
          </div>
        </>
      )}

      {/* 4. 底栏：邮件服务状态 + 刷新 / 通知设置 / 退出 */}
      <footer className="flex h-9 shrink-0 items-center justify-between gap-2 border-t border-[var(--hairline)] pl-4 pr-2">
        <StatusText tone={healthTone(snapshot.health?.level)}>{healthLabel}</StatusText>
        <div className="flex shrink-0 items-center">
          <TrayIconButton
            side="top"
            label={t('tray.refresh', { defaultValue: '刷新' })}
            onClick={(): void => {
              void loadSnapshot()
              onRefresh?.()
            }}
          >
            <RefreshCwIcon
              size={16}
              className={cn(loading && 'animate-spin motion-reduce:animate-none')}
            />
          </TrayIconButton>
          <TrayIconButton
            side="top"
            label={t('tray.settings', { defaultValue: '通知与常驻设置' })}
            onClick={(): void => sendTrayAction({ kind: 'openSettings', tab: 'notifications' })}
          >
            <SettingsIcon size={16} />
          </TrayIconButton>
          <TrayIconButton
            side="top"
            label={t('tray.quit', { defaultValue: '退出 MailAgent' })}
            onClick={(): void => sendTrayAction({ kind: 'quitApp' })}
          >
            <Power strokeWidth={1.75} aria-hidden="true" />
          </TrayIconButton>
        </div>
      </footer>
    </div>
  )
}
