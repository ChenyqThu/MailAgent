// 统一通知中心 hooks（task 08-20-notification-center 步骤 7）。形状照
// `components/contacts/hooks.ts`：工厂 useMemo 一次 + useQuery/useMutation 薄封装，
// 失效统一走 `notificationMutation.ts` 的 `refreshNotifications`（唯一出口）。
//
// 🔴 轮询节拍是 **60s** 不是 5s：主通道是 SSE `notification.changed`（useEventBridge
// 立刻失效），轮询只是断线/远程 web 构建（`HttpApi.onEvent` 恒 no-op，无 SSE）的保险丝
// —— design §4.3 明示「别抄三徽标的 5s 模板」，那是 perf epic 正在消灭的轮询风暴。

import { useCallback, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient, UseMutationResult, UseQueryResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { createNotificationsApi } from '@shared/api/notifications'
import type { NotificationsApi } from '@shared/api/notifications'
import type {
  NotificationCategory,
  NotificationItem,
  NotificationListResult,
  NotificationListState,
  NotificationPreferences,
  NotificationUnreadCount
} from '@shared/api/types/notifications'
import { resolveApiBaseUrl } from '@shared/components/settings/custom-ai/shared'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import type { OptimisticContext } from '@shared/hooks/useOptimisticMutation'
import { deferCommit, useDeferredHidden } from '@shared/lib/deferredCommit'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'

import {
  markItemsRead,
  snoozeTimeLabel,
  withCategoryRead,
  withoutItems,
  withoutOpenItems,
  withoutUnread
} from './notificationModel'
import { refreshNotifications } from './notificationMutation'

/** 刚标为已处理或稍后提醒、还在撤销窗口里的通知。 */
const NOTIFICATION_HIDE_SCOPE = 'notification'

/** SSE 在场时的兜底轮询节拍（design §4.3）。 */
const UNREAD_POLL_MS = 60_000

export function useNotificationsApi(): NotificationsApi {
  return useMemo(() => createNotificationsApi(resolveApiBaseUrl()), [])
}

/** 铃铛徽标数据源。恒查询（通知中心无 flag，design §8.e）；请求失败时 `data` 为
 *  undefined —— 调用方据此**不渲染计数点**（铃铛本身照常在，不白屏也不报错）。
 *  撤销窗口内的通知服务端还算着，这里扣掉，徽标才和列表对得上。 */
export function useNotificationUnreadCount(): UseQueryResult<NotificationUnreadCount> {
  const api = useNotificationsApi()
  const client = useQueryClient()
  const hidden = useDeferredHidden(NOTIFICATION_HIDE_SCOPE)
  return useQuery({
    queryKey: qk.notifications.unreadCount(),
    queryFn: () => api.unreadCount(),
    select: (counts) => {
      if (hidden.size === 0) return counts
      const list = client.getQueryData<NotificationListResult>(qk.notifications.list('open'))
      return withoutOpenItems(
        counts,
        (list?.items ?? []).filter((item) => hidden.has(String(item.id)))
      )
    },
    staleTime: 4_000,
    refetchInterval: UNREAD_POLL_MS
  })
}

/** 面板一屏的条数。服务端上限 100；50 是 design §5 的默认档。 */
const LIST_LIMIT = 50

/** 面板列表的 key/queryFn 配方。**单独抽出来**是为了启动预热（`startupPrefetch.ts` 的 T2）
 *  与面板读的是同一份缓存 —— 预热若在第二处手抄 key 或参数，写进去的是另一条 query，
 *  面板首挂照样冷加载（contactListPagedOptions 同款理由）。 */
export function notificationListOptions(
  api: NotificationsApi,
  state: NotificationListState = 'open'
): {
  queryKey: ReturnType<typeof qk.notifications.list>
  queryFn: () => Promise<NotificationListResult>
  staleTime: number
} {
  return {
    queryKey: qk.notifications.list(state),
    queryFn: () => api.list({ state, limit: LIST_LIMIT }),
    staleTime: 4_000
  }
}

/** 面板列表。活跃态（state='open'，含到期 snoozed）**全类目一份**；`enabled` 由面板开合
 *  驱动 —— 关着的时候不主动重取（启动预热已经把这份缓存放好了，打开即有内容）。
 *  🔴 不按 tab 分查询：切 tab 是前端过滤（`notificationModel::filterByTab`）。 */
export function useNotificationList(open: boolean): UseQueryResult<NotificationListResult> {
  const api = useNotificationsApi()
  const hidden = useDeferredHidden(NOTIFICATION_HIDE_SCOPE)
  const select = useCallback(
    (list: NotificationListResult) =>
      hidden.size === 0 ? list : withoutItems(list, (item) => hidden.has(String(item.id))),
    [hidden]
  )
  return useQuery({
    ...notificationListOptions(api),
    select,
    enabled: open
  })
}

/** 历史（已处理）列表。**独立 key**（`list('resolved')`）+ `enabled` 只在历史态开 ——
 *  活跃态那份缓存不受影响，来回切视图不会互相把对方冲掉。
 *
 *  只拉 `resolved`：`dismissed` 是用户主动丢弃的条目，保持不可见才是它的语义。
 *  单独一个 hook（而不是给 `useNotificationList` 加参数）是有意的：活跃列表的
 *  「恒单参」签名本身是一道回归闸（防 category 回到入参 = 按 tab 分查询的回退）。 */
export function useNotificationHistoryList(open: boolean): UseQueryResult<NotificationListResult> {
  const api = useNotificationsApi()
  return useQuery({
    ...notificationListOptions(api, 'resolved'),
    enabled: open
  })
}

/** 单条已读（天然幂等）：未读点和徽标立刻变，失败恢复并提示。 */
export function useMarkNotificationRead(): UseMutationResult<
  NotificationItem,
  Error,
  NotificationItem,
  OptimisticContext
> {
  const { t } = useTranslation()
  const api = useNotificationsApi()
  return useOptimisticMutation({
    mutationFn: (item: NotificationItem) => api.markRead(item.id),
    optimistic: (item) => [
      patchCache<NotificationListResult>(qk.notifications.list('open'), (list) =>
        markItemsRead(list, (candidate) => candidate.id === item.id)
      ),
      patchCache<NotificationUnreadCount>(qk.notifications.unreadCount(), (counts) =>
        withoutUnread(counts, [item])
      )
    ],
    errorTitle: t('notifications.toast.readFailed')
  })
}

/** 全部已读。`category` 省略 = 全部类别；面板传当前 tab 的 category —— 标的是用户正
 *  看着的那一份（All tab 才是全部）。
 *
 *  没有撤销：后端没有「标回未读」，而延迟提交会把窗口内新到的通知一起标掉。 */
export function useMarkAllNotificationsRead(): UseMutationResult<
  { updated: number },
  Error,
  NotificationCategory | undefined,
  OptimisticContext
> {
  const { t } = useTranslation()
  const api = useNotificationsApi()
  return useOptimisticMutation({
    mutationFn: (category?: NotificationCategory) => api.readAll(category),
    optimistic: (category) => [
      patchCache<NotificationListResult>(qk.notifications.list('open'), (list) =>
        markItemsRead(list, (item) => category === undefined || item.category === category)
      ),
      patchCache<NotificationUnreadCount>(qk.notifications.unreadCount(), (counts) =>
        withCategoryRead(counts, category)
      )
    ],
    errorTitle: t('notifications.toast.readFailed')
  })
}

/** 活跃列表缓存里的这一条。面板开着时，窗口内的变化会经 SSE 刷进来。 */
function cachedOpenItem(client: QueryClient, id: number): NotificationItem | undefined {
  return client
    .getQueryData<NotificationListResult>(qk.notifications.list('open'))
    ?.items.find((candidate) => candidate.id === id)
}

/**
 * 「已处理」和「稍后提醒」都会让通知离开列表，而后端没有反向接口，所以走延迟提交：通知先
 * 消失，提示上带「撤销」，窗口结束才写入。`write` 返回 null = 不写了，通知放回列表。
 */
function useDeferredClose(): (
  item: NotificationItem,
  write: () => Promise<unknown> | null,
  text: { title: string; detail?: string; failed: string }
) => void {
  const { t } = useTranslation()
  const client = useQueryClient()
  return (item, write, { title, detail, failed }) => {
    deferCommit({
      title,
      detail,
      hide: { scope: NOTIFICATION_HIDE_SCOPE, ids: [item.id] },
      commit: async () => {
        const written = write()
        if (written === null) return
        try {
          await written
        } catch (error) {
          // 窗口内已经在别处处理掉了，结果就是用户要的。
          if (asWriteError(error).code !== 'E_INVALID_STATE') throw error
        }
        // 面板关着时列表不会重拉，先从两份缓存里去掉，解除隐藏后才不会又露出来。
        const current = cachedOpenItem(client, item.id)
        if (current !== undefined) {
          client.setQueryData<NotificationListResult>(
            qk.notifications.list('open'),
            (list) => list && withoutItems(list, (candidate) => candidate.id === item.id)
          )
          client.setQueryData<NotificationUnreadCount>(
            qk.notifications.unreadCount(),
            (counts) => counts && withoutOpenItems(counts, [current])
          )
        }
        await refreshNotifications(client)
      },
      onError: (error) => {
        toastFailure({ title: failed, error, t })
        void refreshNotifications(client)
      }
    })
  }
}

/** 稍后提醒。`untilMs` 由调用方按本地时区算好（`notificationModel.ts::snoozeUntilMs`）。 */
export function useSnoozeNotification(): (item: NotificationItem, untilMs: number) => void {
  const { t, i18n } = useTranslation()
  const api = useNotificationsApi()
  const close = useDeferredClose()
  return (item, untilMs) =>
    close(item, () => api.snooze(item.id, untilMs), {
      title: t('notifications.toast.snoozed', {
        time: snoozeTimeLabel(untilMs, Date.now(), i18n.language)
      }),
      detail: item.title,
      failed: t('notifications.toast.snoozeFailed')
    })
}

/** 标为已处理。与「已读」是两个独立轴 —— 不动 readAt，条目从徽标里消失是 state 的效果。 */
export function useResolveNotification(): (item: NotificationItem) => void {
  const { t } = useTranslation()
  const api = useNotificationsApi()
  const client = useQueryClient()
  const close = useDeferredClose()
  return (item) =>
    close(
      item,
      () => {
        // 窗口内同一件事又发生了：后端记在原来那一条上，照样关掉的话，新的这次就没人看见了。
        const latest = cachedOpenItem(client, item.id)
        return latest !== undefined && latest.lastEventAt > item.lastEventAt
          ? null
          : api.resolve(item.id)
      },
      {
        title: t('notifications.toast.resolved', { title: item.title }),
        failed: t('notifications.toast.resolveFailed')
      }
    )
}

export function useNotificationPreferences(): UseQueryResult<NotificationPreferences> {
  const api = useNotificationsApi()
  return useQuery({
    queryKey: qk.notifications.preferences(),
    queryFn: () => api.getPreferences(),
    staleTime: 30_000
  })
}

type PreferencesPatch = Partial<NotificationPreferences>

interface PreferencesWrite {
  patch: PreferencesPatch
  /** 改之前的完整设置，`mirror` 失败时用它写回。 */
  previous: NotificationPreferences
}

/**
 * 通知偏好：点下去立刻生效，失败恢复原值并提示一次。`mirror` 把保存后的结果抄一份到别处
 * （桌面端的离线兜底配置），只在保存成功后执行；它失败时偏好也写回原值，两边保持一致。
 */
export function useUpdateNotificationPreferences({
  mirror,
  onSuccess
}: {
  mirror?: (saved: NotificationPreferences, patch: PreferencesPatch) => Promise<void>
  onSuccess?: (patch: PreferencesPatch) => void
} = {}): UseMutationResult<NotificationPreferences, Error, PreferencesWrite> {
  const { t } = useTranslation()
  const api = useNotificationsApi()
  return useOptimisticMutation({
    mutationFn: async ({ patch, previous }: PreferencesWrite) => {
      const saved = await api.updatePreferences(patch)
      try {
        await mirror?.(saved, patch)
      } catch (error) {
        const keys = Object.keys(patch) as Array<keyof NotificationPreferences>
        await api.updatePreferences(
          Object.fromEntries(keys.map((key) => [key, previous[key]])) as PreferencesPatch
        )
        throw error
      }
      return saved
    },
    optimistic: ({ patch }) => [
      patchCache<NotificationPreferences>(
        qk.notifications.preferences(),
        (current) => ({ ...current, ...patch }),
        { exact: true }
      )
    ],
    errorTitle: t('settings.notifications.channels.saveFailed'),
    onSuccess: (_saved, { patch }) => onSuccess?.(patch)
  })
}
