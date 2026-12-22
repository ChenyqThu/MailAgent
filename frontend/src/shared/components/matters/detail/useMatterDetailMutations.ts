import { useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type {
  Matter,
  MatterDetailResponse,
  MatterItemCreateInput,
  MatterMutationResult,
  MatterPatchInput,
  MatterResourceListItem
} from '@shared/api/types/matter'
import {
  patchCache,
  useOptimisticMutation,
  type OptimisticMutationOptions
} from '@shared/hooks/useOptimisticMutation'
import { qk } from '@shared/lib/queryKeys'

import { useMattersApi } from '../hooks'
import { refreshMatter, queueMatterWrite, useMatterMutation } from '../matterMutation'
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
  setDeleteOpen(open: boolean): void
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
}

export function useMatterDetailMutations({
  matterId,
  matter: shownMatter,
  setDeleteOpen,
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

  const setFields = (
    change: MatterQuickFields,
    onSaved?: (result: MatterMutationResult) => void
  ): void => {
    if (!matter) return
    const write = { matterId, seenVersion: matter.version, change, onSaved }
    if (change.tags) tagPatch.mutate(write)
    else quickPatch.mutate(write)
  }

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

  return {
    refresh,
    patch,
    patchAgentConfig,
    transition,
    addItem,
    setFields,
    permanentDelete,
    toggleResourcePin,
    cancelRun
  }
}
