import { useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type {
  Matter,
  MatterDetailResponse,
  MatterItem,
  MatterItemCreateInput,
  MatterItemExecProfile,
  MatterItemPatchInput,
  MatterMutationResult,
  MatterPatchInput,
  MatterResourceListItem,
  MatterUpdateSummary
} from '@shared/api/types/matter'
import {
  patchCache,
  useOptimisticMutation,
  type OptimisticMutationOptions
} from '@shared/hooks/useOptimisticMutation'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastSuccess } from '@shared/state/toast'

import { useMattersApi } from '../hooks'
import type { ReviewAcceptPayload } from '../MatterUpdateReview'
import {
  refreshMatter,
  isMatterStaleError,
  queueMatterWrite,
  useMatterMutation
} from '../matterMutation'
import { toastMatterFailure, matterWriteErrorText } from '../matterWriteErrorText'
import {
  useMatterLifecycle,
  type MatterLifecycleOperation,
  type MatterLifecycleReturnCause
} from '../useMatterLifecycle'
import type { useMatterUndoToast } from '../useMatterUndoToast'

type MattersApi = ReturnType<typeof useMattersApi>

/** 点一下就改完的字段：先在界面上生效，再写入。 */
export type MatterQuickFields = Pick<
  MatterPatchInput,
  'status' | 'health' | 'priority' | 'tags' | 'due_at' | 'goal_checks'
>

export interface UseMatterDetailMutationsArgs {
  matterId: string
  matter: Matter | undefined
  updates: readonly MatterUpdateSummary[]
  reviewId: number | null
  setDeleteOpen(open: boolean): void
  setReviewId(id: number | null): void
  setReviewError(error: string | null): void
  onRemoved(): void
  /** 归档或移入回收站：写入发出之前调用，这时清单里还有这一行。 */
  onLifecycleLeave?(matterId: string): void
  /** 上面两个动作失败回滚或被撤销之后调用。 */
  onLifecycleUndone?(matterId: string, cause: MatterLifecycleReturnCause): void
  pushUndoToast: ReturnType<typeof useMatterUndoToast>
}

export interface MatterDetailMutations {
  refresh(): Promise<void>
  patch: UseMutationResult<Awaited<ReturnType<MattersApi['patch']>>, Error, MatterPatchInput>
  patchAgentConfig: UseMutationResult<
    Awaited<ReturnType<MattersApi['patch']>>,
    Error,
    { input: MatterPatchInput; expectedVersion: number }
  >
  /** 归档、取消归档、移入回收站、恢复。界面先变，失败换回。 */
  transition: { mutate(operation: MatterLifecycleOperation): void; isPending: boolean }
  addItem: UseMutationResult<
    Awaited<ReturnType<MattersApi['createItem']>>,
    Error,
    MatterItemCreateInput
  >
  /** 改状态、健康度、优先级、标签、截止时间、完成标志。界面立即变，失败回滚；`onSaved`
   *  在写入成功后调用（用来出撤销提示）。 */
  setFields(input: MatterQuickFields, onSaved?: (result: MatterMutationResult) => void): void
  /** 勾选 / 取消勾选行动项。界面立即变，失败回滚；勾完成后给撤销。 */
  toggleItem(item: MatterItem): void
  /** 正在写入的条目，只锁这几行。 */
  busyItemIds: ReadonlySet<number>
  setItemProfile: UseMutationResult<
    Awaited<ReturnType<MattersApi['patchItem']>>,
    Error,
    { item: MatterItem; profile: MatterItemExecProfile }
  >
  /** 改条目的标题或说明。 */
  editItem: UseMutationResult<
    Awaited<ReturnType<MattersApi['patchItem']>>,
    Error,
    { item: MatterItem; change: Pick<MatterItemPatchInput, 'title' | 'description'> }
  >
  removeItem: UseMutationResult<Awaited<ReturnType<MattersApi['deleteItem']>>, Error, MatterItem>
  permanentDelete: UseMutationResult<
    Awaited<ReturnType<MattersApi['permanentDelete']>>,
    Error,
    string
  >
  toggleResourcePin: UseMutationResult<
    Awaited<ReturnType<MattersApi['patchResource']>>,
    Error,
    MatterResourceListItem
  >
  cancelRun: UseMutationResult<Awaited<ReturnType<MattersApi['cancelRun']>>, Error, number>
  reviewMutation: UseMutationResult<
    | Awaited<ReturnType<MattersApi['acceptUpdate']>>
    | Awaited<ReturnType<MattersApi['rejectUpdate']>>,
    Error,
    { kind: 'accept'; payload: ReviewAcceptPayload } | { kind: 'reject'; payload: string }
  >
}

export function useMatterDetailMutations({
  matterId,
  matter: shownMatter,
  updates,
  reviewId,
  setDeleteOpen,
  setReviewId,
  setReviewError,
  onRemoved,
  onLifecycleLeave,
  onLifecycleUndone,
  pushUndoToast
}: UseMatterDetailMutationsArgs): MatterDetailMutations {
  const { t } = useTranslation()
  const api = useMattersApi()
  const queryClient = useQueryClient()
  // 切换事项后、新数据到达前，页面上还是上一条的内容；这时的写入会落到新事项上。
  const matter = shownMatter?.public_id === matterId ? shownMatter : undefined

  // 🔴 清单单源在 `matterMutation.refreshMatter` —— 这里曾经手抄过一份七行的失效清单，
  // 漏了焦点页跨事项的 `pending-updates` 聚合键（0818「接受的提案还留在待审阅里」的病根）。
  // resources / stakeholders / runs / updates 都挂在 `detail(id)` 前缀下，前缀一失效就连带刷新。
  const refresh = (): Promise<void> => refreshMatter(queryClient, matterId)

  const write = <T extends MatterMutationResult>(
    run: (expectedVersion: number) => Promise<T>
  ): Promise<T> =>
    matter
      ? queueMatterWrite(queryClient, matterId, matter.version, run)
      : Promise.reject(new Error('Matter is not loaded'))

  const patch = useMatterMutation({
    matterId,
    mutationFn: (input: MatterPatchInput) =>
      write((expectedVersion) => api.patch(matterId, input, { expectedVersion })),
    onSuccess: () => void refresh(),
    onError: (error) => toastMatterFailure(t('matters.toast.saveFailed'), error, t)
  })

  /**
   * 跟进规则模态专用：`expectedVersion` 由模态给（它打开时冻结的那一版），不取这里的
   * 「当前最新」。🔴 上面那个 `patch` 在**发起时**读 `matter.version`，对于「挂载时初始化
   * 草稿、之后才提交」的模态等于把乐观锁架空：期间别处改了排程，保存会带着新版本号把它
   * 静默覆盖。失败也不弹 toast —— 错误要留在模态里，草稿才不会丢。
   */
  const patchAgentConfig = useMatterMutation({
    matterId,
    meta: { skipErrorFallback: true },
    mutationFn: ({
      input,
      expectedVersion
    }: {
      input: MatterPatchInput
      expectedVersion: number
    }) => api.patch(matterId, input, { expectedVersion }),
    onSuccess: () => void refresh()
  })

  const lifecycle = useMatterLifecycle({
    onLeave: onLifecycleLeave,
    onReturn: onLifecycleUndone,
    pushUndoToast
  })
  const transition = {
    mutate: (operation: MatterLifecycleOperation): void => {
      if (matter) lifecycle.run(matter, operation)
    },
    isPending: lifecycle.isPending
  }

  const addItem = useMatterMutation({
    matterId,
    mutationFn: (input: MatterItemCreateInput) =>
      write((expectedVersion) => api.createItem(matterId, input, { expectedVersion })),
    onSuccess: () => void refresh(),
    onError: (error) => toastMatterFailure(t('matters.toast.saveFailed'), error, t)
  })

  // 目标事项和版本放进变量：写入途中切到别的事项，回调仍作用在原来那一条上。
  type QuickWrite<T> = {
    matterId: string
    seenVersion: number
    change: T
    onSaved?: (result: MatterMutationResult) => void
  }
  const optimisticDetail = (
    target: string,
    update: (current: MatterDetailResponse) => MatterDetailResponse
  ): ReturnType<typeof patchCache>[] => [
    patchCache<MatterDetailResponse>(qk.matters.detail(target), update, { exact: true })
  ]
  const quickWriteFeedback = {
    errorTitle: t('matters.toast.saveFailed'),
    errorDetail: (error: Error) => matterWriteErrorText(error, t)
  }

  const quickPatchOptions: OptimisticMutationOptions<
    Awaited<ReturnType<MattersApi['patch']>>,
    QuickWrite<MatterQuickFields>
  > = {
    ...quickWriteFeedback,
    mutationFn: ({ matterId: target, seenVersion, change }: QuickWrite<MatterQuickFields>) =>
      queueMatterWrite(queryClient, target, seenVersion, (expectedVersion) =>
        api.patch(target, change, { expectedVersion })
      ),
    optimistic: ({ matterId: target, change }) =>
      optimisticDetail(target, (current) => ({
        ...current,
        matter: { ...current.matter, ...change }
      })),
    onSuccess: (result, variables) => {
      void refreshMatter(queryClient, variables.matterId)
      variables.onSaved?.(result)
    },
    onError: (_error, variables) => void refreshMatter(queryClient, variables.matterId)
  }
  const quickPatch = useOptimisticMutation(quickPatchOptions)
  const tagPatch = useOptimisticMutation({
    ...quickPatchOptions,
    errorTitle: t('matters.tags.assignFailed')
  })

  const updateItem = useOptimisticMutation({
    ...quickWriteFeedback,
    mutationFn: ({
      matterId: target,
      seenVersion,
      change: { itemId, ...fields }
    }: QuickWrite<{ itemId: number; status: 'done' | 'open'; completed_at: number | null }>) =>
      queueMatterWrite(queryClient, target, seenVersion, (expectedVersion) =>
        api.patchItem(target, itemId, fields, { expectedVersion })
      ),
    optimistic: ({ matterId: target, change: { itemId, ...fields } }) =>
      optimisticDetail(target, (current) => ({
        ...current,
        items: current.items?.map((item) => (item.id === itemId ? { ...item, ...fields } : item))
      })),
    onSuccess: (result, variables) => {
      void refreshMatter(queryClient, variables.matterId)
      variables.onSaved?.(result)
    },
    onError: (_error, variables) => void refreshMatter(queryClient, variables.matterId)
  })

  const setFields = (
    change: MatterQuickFields,
    onSaved?: (result: MatterMutationResult) => void
  ): void => {
    if (!matter) return
    const write = { matterId, seenVersion: matter.version, change, onSaved }
    if (change.tags) tagPatch.mutate(write)
    else quickPatch.mutate(write)
  }
  const toggleItem = (item: MatterItem): void => {
    if (!matter) return
    const done = item.status !== 'done'
    updateItem.mutate({
      matterId,
      seenVersion: matter.version,
      change: {
        itemId: item.id,
        status: done ? 'done' : 'open',
        completed_at: done ? Date.now() : null
      },
      onSaved: done
        ? (result) =>
            pushUndoToast(t('matters.tasks.completed', { title: item.title }), result, matterId)
        : undefined
    })
  }

  // L4 批次 3 —— 行动项的**执行档**（`exec_profile`）走既有 item PATCH 面，不新开端点：
  // 派发时服务端从 item 冻结这一档，所以改的是「以后派出去按哪档结算」。
  // 派发方式下拉和置顶：界面先变，失败换回并说明。
  const setItemProfile = useOptimisticMutation({
    ...quickWriteFeedback,
    mutationFn: ({ item, profile }: { item: MatterItem; profile: MatterItemExecProfile }) =>
      write((expectedVersion) =>
        api.patchItem(matterId, item.id, { exec_profile: profile }, { expectedVersion })
      ),
    optimistic: ({ item, profile }) =>
      optimisticDetail(matterId, (current) => ({
        ...current,
        items: current.items?.map((row) =>
          row.id === item.id ? { ...row, exec_profile: profile } : row
        )
      })),
    onSuccess: () => void refresh(),
    onError: () => void refresh()
  })

  // G-11 —— 行内改标题、改说明、删除条目。与勾选完成同一条用户直接操作路径（patchItem/deleteItem +
  // 乐观锁），不是 Agent 提案；删除是软删（后端留 restoreItem 反向通道），不弹二次确认。
  const editItem = useMatterMutation({
    matterId,
    mutationFn: ({
      item,
      change
    }: {
      item: MatterItem
      change: Pick<MatterItemPatchInput, 'title' | 'description'>
    }) => write((expectedVersion) => api.patchItem(matterId, item.id, change, { expectedVersion })),
    onSuccess: () => void refresh(),
    onError: (error) => toastMatterFailure(t('matters.toast.saveFailed'), error, t)
  })

  const removeItem = useMatterMutation({
    matterId,
    mutationFn: (item: MatterItem) =>
      write((expectedVersion) => api.deleteItem(matterId, item.id, { expectedVersion })),
    onSuccess: (result, item) => {
      void refresh()
      pushUndoToast(
        t('matters.item.deleted', { title: item.title }),
        result,
        result.matter?.public_id ?? matterId
      )
    },
    onError: (error) => toastMatterFailure(t('matters.toast.saveFailed'), error, t)
  })

  const permanentDelete = useMatterMutation({
    matterId,
    mutationFn: async (confirmation: string) => {
      if (!matter) throw new Error('Matter is not loaded')
      return api.permanentDelete(matterId, confirmation, {
        expectedVersion: matter.version,
        reason: 'user_confirmed_permanent_delete'
      })
    },
    onSuccess: async () => {
      // 走 refreshMatter 而不是只刷 list：永久删除会 CASCADE 掉这个事项的 pending 提案，
      // 焦点页那份跨事项聚合不失效就会留下指向已消失事项的幽灵条目。
      await refresh()
      setDeleteOpen(false)
      onRemoved()
    },
    onError: (error) => toastMatterFailure(t('matters.toast.deleteFailed'), error, t)
  })

  const toggleResourcePin = useOptimisticMutation({
    ...quickWriteFeedback,
    mutationFn: (item: MatterResourceListItem) =>
      write((expectedVersion) =>
        api.patchResource(
          matterId,
          item.resource.id,
          { pinned: !item.link.pinned },
          { expectedVersion }
        )
      ),
    optimistic: (item) => [
      patchCache<MatterResourceListItem[]>(
        qk.matters.resources(matterId),
        (current) =>
          current.map((row) =>
            row.resource.id === item.resource.id
              ? { ...row, link: { ...row.link, pinned: !item.link.pinned } }
              : row
          ),
        { exact: true }
      )
    ],
    onSuccess: () => void refresh(),
    onError: () => void refresh()
  })

  const cancelRun = useMatterMutation({
    matterId,
    mutationFn: (runId: number) => api.cancelRun(matterId, runId),
    onSuccess: () => void refresh(),
    onError: (error) => toastMatterFailure(t('matters.runs.cancelFailed'), error, t)
  })
  const reviewMutation = useMatterMutation({
    matterId,
    // 提案或事项过期时由审阅面就地说明（setReviewError），不需要全局兜底再弹一条提示。
    meta: { skipErrorFallback: true },
    mutationFn: ({
      kind,
      payload
    }: { kind: 'accept'; payload: ReviewAcceptPayload } | { kind: 'reject'; payload: string }) => {
      if (!matter || reviewId == null) return Promise.reject(new Error('Review is not loaded'))
      return kind === 'accept'
        ? api.acceptUpdate(
            matterId,
            reviewId,
            {
              selected_change_ids: payload.selectedIds,
              edited_changes: payload.editedChanges,
              edited_summary: payload.editedSummary
            },
            { expectedVersion: matter.version }
          )
        : api.rejectUpdate(matterId, reviewId, payload, { expectedVersion: matter.version })
    },
    // G-33 —— 接受/拒绝各报各的后果（设计 §2.23）。
    // 🔴 **两者都不带撤销**：`accept_update` / `reject_update` 在服务端不产出 undo descriptor
    // （service.py 那两个方法没有 `_undo_descriptor` 调用），也没有等价的反向端点 —— 接受会
    // 把 N 项变化落进正式状态并写多条事件，"反过来"不是一次调用能表达的。这里如实只报结果，
    // 不做假撤销按钮。
    onSuccess: async (_result, variables) => {
      // updates 从新到旧，先审最早的一份。
      const next = updates.filter((item) => item.id !== reviewId).at(-1)
      setReviewError(null)
      await refresh()
      toastSuccess(
        variables.kind === 'accept'
          ? t('matters.toast.reviewAccepted', {
              // 与提案计数同一口径（Python proposal_change_count）：摘要即当前状态，也算一项。
              count:
                variables.payload.selectedIds.length +
                ((
                  variables.payload.editedSummary ??
                  updates.find((item) => item.id === reviewId)?.summary
                )?.trim()
                  ? 1
                  : 0)
            })
          : t('matters.toast.reviewRejected')
      )
      setReviewId(next?.id ?? null)
    },
    onError: (error) => {
      // 🔴 这里**只剩文案**：重新拉取由 `useMatterMutation` 统一做掉了（原来这一处是全仓
      // 唯一写对了的，另外四处漏了 —— 那正是 0812「完全无法操作」的成因）。别在这里再抄
      // 一遍 invalidate，两套刷新会漂开。
      const writeError = asWriteError(error)
      if (isMatterStaleError(error)) {
        setReviewError(
          writeError.code === 'E_UPDATE_STALE'
            ? t('matters.review.staleReload')
            : t('matters.review.versionReload')
        )
        return
      }
      toastMatterFailure(t('matters.toast.saveFailed'), error, t)
    }
  })

  const busyItemIds = new Set<number>()
  if (editItem.isPending) busyItemIds.add(editItem.variables.item.id)
  if (removeItem.isPending) busyItemIds.add(removeItem.variables.id)
  if (updateItem.isPending) busyItemIds.add(updateItem.variables.change.itemId)

  return {
    refresh,
    patch,
    patchAgentConfig,
    transition,
    addItem,
    setFields,
    toggleItem,
    busyItemIds,
    setItemProfile,
    editItem,
    removeItem,
    permanentDelete,
    toggleResourcePin,
    cancelRun,
    reviewMutation
  }
}
