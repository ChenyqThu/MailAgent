import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  Archive,
  ArrowLeft,
  Hourglass,
  Pencil,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2
} from 'lucide-react'

import type { ReportAgentConfig } from '@shared/api/types'
import { MATTER_TAG_DEFAULT_COLOR, MATTER_TAG_DEFAULT_SHAPE } from '@shared/api/types/matter'
import type {
  MatterItemDispatch,
  MatterItem,
  MatterMutationResult,
  MatterPatchInput,
  MatterResourceListItem,
  MatterStatus,
  MatterTagDefinition,
  MatterUpdateSummary
} from '@shared/api/types/matter'
import { preview } from '@shared/components/agents/schedule/occurrences'
import { sentenceText } from '@shared/components/agents/schedule/sentence'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { MessageSquareIcon } from '@shared/components/icons'
import { useMediaQuery } from '@shared/hooks/useMediaQuery'
import { isEditableTarget } from '@shared/hooks/useShortcut'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { useNowTick } from '@shared/hooks/useNowTick'
import { useViewMemory } from '@shared/hooks/useViewMemory'
import { cn } from '@shared/lib/cn'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { DUR, gsap, useGSAP } from '@shared/lib/gsap'
import { formatMatterDateTime } from '@shared/lib/matterDerive'
import { matterTitle } from '@shared/lib/matterTitle'
import { qk } from '@shared/lib/queryKeys'
import { useActiveEmail } from '@shared/state/active-email'
import {
  hideChatModal,
  openMatterChat,
  startMatterChatWithPrompt,
  toggleChatModal,
  useAIChatPanel
} from '@shared/state/ai-chat-panel'
import { setObjectTabTitle } from '@shared/state/tab-workspace-bridge'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastInfo, toastSuccess } from '@shared/state/toast'

import { decisionOwnsKey } from './assistant/decisionRegion'
import type { MatterDecisionsHandle } from './assistant/useMatterDecisions'
import {
  useMatterAgentProfiles,
  useMatterFlags,
  useMatterItemDispatches,
  useMatterPendingUpdates,
  useMatterRuns,
  useMattersApi,
  useStartMatterRun
} from './hooks'
import { MatterAgentConfigModal } from './MatterAgentConfigModal'
import {
  MatterContextScope,
  MatterResourcesPanel,
  MatterStakeholdersPanel
} from './MatterContextPanels'
import { MatterProgressLane } from './MatterProgressLane'
import { MatterRunsPane } from './MatterRunsPane'
import { MatterDetailSkeleton } from './MatterSkeleton'
import { MatterTagManagerModal } from './MatterTagManagerModal'
import { MatterTagPickerPanel } from './MatterTagPicker'
import { MatterUpdateReview } from './MatterUpdateReview'
import { parseMatterSchedule } from './matterSchedule'
import { isMatterStaleError } from './matterMutation'
import { matterDetailQueryOptions } from './matterDetailQuery'
import { registerMatterIdentity } from './matterTabIdentity'
import {
  listMatterTagsSafely,
  MATTER_TAGS_QUERY_KEY,
  mergeMatterTagDefinitions
} from './matterTags'
import { resolveMatterCitationTarget } from './navigation'
import { ResourceDrawer } from './ResourceDrawer'
import { RunOverlay } from './RunOverlay'
import type { MatterRunStepsEntry } from './steps/runSteps'
import { useMatterRunSteps } from './steps/useMatterRunSteps'
import { matterKeysYield, useMatterDetailShortcuts } from './useMatterShortcuts'
import { MATTER_WIDE_QUERY } from './useMatterChatColumn'
import { useMatterWorkspace, type MatterPanel } from './matterWorkspaceStore'
import { useMatterUndoToast } from './useMatterUndoToast'
import { toastMatterFailure } from './matterWriteErrorText'
import { SUGGESTION_HIDE_SCOPE, withoutRejectedSuggestions } from './suggestionReject'
import { MatterBriefPanel } from './detail/MatterBriefPanel'
import { MatterDeleteDialog } from './detail/MatterDeleteDialog'
import { MatterLifecycleBanner, MatterPrevNext } from './detail/MatterDetailControls'
import { MatterHeader, type MatterPanelEntry } from './detail/MatterHeader'
import { MatterMoreMenu } from './detail/MatterMoreMenu'
import { MatterRecentProgress } from './detail/MatterRecentProgress'
import { MatterSidePanel } from './detail/MatterSidePanel'
import { MatterTaskList } from './detail/MatterTaskList'
import { isTaskKind } from './detail/matterTasks'
import { focusTask } from './detail/taskFocus'
import { PickerLoading } from './MatterRelationsSection'
import { progressDraftKey, readMatterEditDraft } from './detail/matterEditDrafts'
import { useMatterDetailMutations } from './detail/useMatterDetailMutations'
import type { MatterLifecycleReturnCause } from './useMatterLifecycle'
import { waitingContextText } from './detail/waitingContext'

/** 模块级常量 = 引用稳定：`?? []` 每次 render 新建数组，会让下游 memo 全部失效。 */
const EMPTY_DISPATCHES: readonly MatterItemDispatch[] = []
const EMPTY_AGENT_PROFILES: readonly ReportAgentConfig[] = []
const EMPTY_RUN_ENTRIES: readonly MatterRunStepsEntry[] = []

interface MatterDetailProps {
  matterId: string
  onBack(): void
  onRemoved(): void
  /** 归档或移入回收站成功后调用，此时清单还没刷新：事项页据此换到相邻的一条。 */
  onLifecycleLeave?(matterId: string): void
  onLifecycleUndone?(matterId: string, cause: MatterLifecycleReturnCause): void
  initialReviewId?: number | null
  onReviewOpened?(): void
  /** 从别处跳到某条任务：展开它并滚到眼前。 */
  initialItemId?: number | null
  onItemOpened?(): void
  navigationMatterIds?: readonly string[]
  onNavigateMatter?(matterId: string): void
}

export function MatterDetail({
  matterId,
  onBack,
  onRemoved,
  onLifecycleLeave,
  onLifecycleUndone,
  initialReviewId = null,
  onReviewOpened,
  initialItemId = null,
  onItemOpened,
  navigationMatterIds = [],
  onNavigateMatter
}: MatterDetailProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const api = useMattersApi()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const setActiveEmail = useActiveEmail((state) => state.setActive)
  const panel = useMatterWorkspace((state) => state.panel)
  const setPanel = useMatterWorkspace((state) => state.setPanel)
  const openTask = useMatterWorkspace((state) => state.openTask)
  const setOpenTask = useMatterWorkspace((state) => state.setOpenTask)
  const wide = useMediaQuery(MATTER_WIDE_QUERY)
  const chatVisible = useAIChatPanel((state) => state.visible)
  // 大于 0 时「助手该知道什么」直接进编辑；每次从「写下目标」打开加 1，让面板重新挂载。
  const [briefEdit, setBriefEdit] = useState(0)
  const addInputRef = useRef<HTMLInputElement>(null)
  // 记录框里有没保存的进展时，回到这条事项要接着开着。
  const [progressComposerOpen, setProgressComposerOpen] = useState(
    () => readMatterEditDraft(progressDraftKey(matterId, 'new')) !== undefined
  )
  const [statusOpen, setStatusOpen] = useState(false)
  const [waitingEditing, setWaitingEditing] = useState(false)
  const [tagManagerOpen, setTagManagerOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  // 抽屉只记打开的是哪份资料，显示的是资料缓存里最新的那一行，写入后跟着变；缓存里找不到
  // 时才用打开时的那份。
  const [drawerSnapshot, setDrawerSnapshot] = useState<MatterResourceListItem | null>(null)
  const [reviewId, setReviewId] = useState<number | null>(null)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const now = useNowTick()
  const [overlayRunId, setOverlayRunId] = useState<number | null>(null)
  const agentConfigOpen = useMatterWorkspace((state) => state.agentConfigFor === matterId)
  const reopenAgentConfig = useMatterWorkspace((state) => state.reopenAgentConfig)
  const closeAgentConfig = useMatterWorkspace((state) => state.closeAgentConfig)
  useEffect(() => () => closeAgentConfig(matterId), [closeAgentConfig, matterId])
  const { matterAgentEnabled } = useMatterFlags()
  const runsQuery = useMatterRuns(matterId, matterAgentEnabled)
  // 本事项的待审提案 = 工作台那份跨事项聚合缓存的切片，**不是**第二个请求
  // （同 query key ⇒ react-query 只发一次；原来这里另发一次 `/{id}/updates`）。
  const updatesQuery = useMatterPendingUpdates(matterId, matterAgentEnabled)
  const startRun = useStartMatterRun(matterId)
  // query-optional: 只用来在跟进标签上写跟进配置的名字，读不到就用通用说法「跟进 Agent」
  const profilesQuery = useMatterAgentProfiles(matterAgentEnabled)
  // L4 批次 3 —— 本事项名下的全部行动项派发（一次请求，行内按 item_id 切片）。
  // 逐行各拉一次 = 一屏行动项就是一屏请求。
  // query-pending-ok: 读取中各行只是先不画派发状态，到了再补上；这时误点派发会被服务端以「已有进行中的派发」拒绝
  const dispatchesQuery = useMatterItemDispatches(matterId, matterAgentEnabled)
  // 任务行上的步骤和助手头像共用的快照；实时更新由 SSE 直接写这份缓存。
  // query-optional: 读不到就不显示步骤；行上的派发状态来自派发查询，不受影响
  const runStepsQuery = useMatterRunSteps(matterId, matterAgentEnabled)
  const runEntries = runStepsQuery.data ?? EMPTY_RUN_ENTRIES
  const runStepsByDispatch = useMemo(
    () => new Map(runEntries.map((entry) => [entry.dispatchId, entry])),
    [runEntries]
  )
  const decisionsRef = useRef<MatterDecisionsHandle>(null)
  const navigationIndex = useMemo(
    () => navigationMatterIds.indexOf(matterId),
    [matterId, navigationMatterIds]
  )
  const navigationTotal = navigationMatterIds.length
  const showNavigation = Boolean(onNavigateMatter) && navigationIndex >= 0 && navigationTotal > 0
  const canNavigatePrevious = showNavigation && navigationIndex > 0
  const canNavigateNext = showNavigation && navigationIndex < navigationTotal - 1
  const navigateByOffset = useCallback(
    (offset: -1 | 1): void => {
      const nextMatterId = navigationMatterIds[navigationIndex + offset]
      if (nextMatterId) onNavigateMatter?.(nextMatterId)
    },
    [navigationIndex, navigationMatterIds, onNavigateMatter]
  )
  const handlePreviousMatter = useCallback(() => {
    navigateByOffset(-1)
  }, [navigateByOffset])
  const handleNextMatter = useCallback(() => {
    navigateByOffset(1)
  }, [navigateByOffset])

  const detail = useQuery({
    ...matterDetailQueryOptions(api, matterId),
    // 缓存配方同 useEmailListRows（速赢包 §2）: 详情三件套的实时性靠写侧
    // refreshMatter（invalidate detail 前缀）与 `matter.changed` SSE, 不靠 15s staleTime
    // —— 后者只会让「切走再回 / 在两条事项间来回点」每次都重拉。
    //
    // task 08-20 P0-2 —— `placeholderData: (prev) => prev`: 换选中事项时 key 变，data 会塌成
    // undefined、整个详情面缩成一行「加载中」（跳转体验最差的一处）。留住上一条的内容，等新
    // 数据到达再整体换掉。🔴 占位期间 `matter` 是**上一条**的（public_id / version 都是旧的），
    // 所以下方渲染整棵树 `pointer-events-none`：否则一次点击会带着新 `matterId` + 旧
    // `expectedVersion` 发出去（乐观锁必然打回，还会顺手刷一遍缓存）。
    placeholderData: (previous) => previous
  })
  const matter = detail.data?.matter
  const items = detail.data?.items ?? []
  // curated 进展（task 08-25）与全量事件是**两份**数据：前者是「事情的发展脉络」，
  // 后者是操作日志。同一次 detail 请求取回，不各发一次。
  const progress = detail.data?.progress ?? []
  const timeline = detail.data?.timeline ?? []
  // 这两条与 detail 同步换：只给 detail 加占位的话，切换瞬间会出现「标题还是上一条、上下文
  // 却空了」的混搭态（比整体停一拍更容易被读成数据丢了）。
  const resources = useQuery({
    queryKey: qk.matters.resources(matterId),
    queryFn: () => api.listResources(matterId, { includeUnavailable: true }),
    placeholderData: (previous) => previous,
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  })
  const drawerItem =
    drawerSnapshot &&
    (resources.data?.find((row) => row.resource.id === drawerSnapshot.resource.id) ??
      drawerSnapshot)
  const stakeholders = useQuery({
    queryKey: qk.matters.stakeholders(matterId),
    queryFn: () => api.listStakeholders(matterId),
    placeholderData: (previous) => previous,
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  })
  const tagsQuery = useQuery<{ items: MatterTagDefinition[] }>({
    queryKey: MATTER_TAGS_QUERY_KEY,
    queryFn: () => listMatterTagsSafely(api),
    meta: { optional: '只提供标签的颜色和形状；读不到时事项自带的标签名照常显示，用默认样式' },
    // 与 MattersWorkspace 的同一份标签缓存（同 key）——两处参数保持一致。
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  })
  const rejectedSuggestions = useDeferredHidden(SUGGESTION_HIDE_SCOPE)
  const resourceItems = useMemo(
    () => withoutRejectedSuggestions(resources.data ?? [], rejectedSuggestions),
    [rejectedSuggestions, resources.data]
  )
  const hasSuggestedResources = resourceItems.some((item) => item.link.confirmed_at === null)
  const stakeholderItems = stakeholders.data ?? []
  // 读失败和读到空是两回事：失败时上下文页说没加载出来，计数也不报 0。
  const resourcesFailed = resources.isError && resources.data === undefined
  const stakeholdersFailed = stakeholders.isError && stakeholders.data === undefined
  const tagItems = useMemo(
    () => mergeMatterTagDefinitions(tagsQuery.data?.items ?? [], matter?.tags ?? []),
    [matter?.tags, tagsQuery.data?.items]
  )
  const runs = runsQuery.data?.items ?? []
  // 🔴 归档 / 回收站里的事项**不在**聚合端点的口径里（它只查活跃事项），但归档前留下的
  // 待审提案还挂在那儿，而清账入口只有详情页这一个（同 D11「agent flag 关掉仍可清账」）。
  // 所以非活跃事项退回逐事项取一次；活跃事项（进入事项页的常规路径）这条查询恒 disabled，
  // 一个请求都不多发。
  const matterIsLive = matter ? matter.archived_at == null && matter.deleted_at == null : true
  const inactiveUpdates = useQuery({
    queryKey: [...qk.matters.detail(matterId), 'updates', 'pending'],
    queryFn: () => api.listUpdates(matterId, 'pending'),
    enabled: matterAgentEnabled && !matterIsLive,
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  })
  const updates: MatterUpdateSummary[] = matterIsLive
    ? (updatesQuery.data ?? [])
    : (inactiveUpdates.data?.items ?? [])
  // 待审提案没读出来时不能当成「没有提案」：R 键和命令面板的审阅入口都靠它。
  const updatesSource = matterIsLive ? updatesQuery : inactiveUpdates
  const updatesFailed = updatesSource.isError && updatesSource.data === undefined
  const profiles = profilesQuery.data ?? []
  const activeRun = runs.find(
    (run) => run.lifecycle_state === 'queued' || run.lifecycle_state === 'running'
  )
  const overlayRun = runs.find((run) => run.id === overlayRunId)
  // ── 08-27 标签工作区（Lane W）────────────────────────────────────────────
  // 🔴 placeholder 期间 detail.data 是**上一条**的（上方 query 头注释），一律以
  // public_id === matterId 收窄后再碰标签面。
  const loadedMatter =
    detail.data?.matter && detail.data.matter.public_id === matterId ? detail.data.matter : null
  // 收集箱只有任务：没有目标、状态、干系人和进展，也不能归档。
  const inbox = loadedMatter?.builtin === 'inbox'
  const loadedTitle = loadedMatter ? matterTitle(loadedMatter.title, loadedMatter.builtin, t) : ''
  useEffect(() => {
    if (inbox) setPanel(null)
  }, [inbox, setPanel])
  // 身份注册（数值 id ↔ public_id）+ 标签标题回填（bridge 同值不写）。
  useEffect(() => {
    if (!loadedMatter) return
    registerMatterIdentity(loadedMatter.id, loadedMatter.public_id)
    if (loadedTitle) setObjectTabTitle('matter', loadedMatter.id, loadedTitle)
  }, [loadedMatter, loadedTitle])
  const reduceMotion = useReducedMotion()
  // 每标签滚动位置：切走时存进标签，切回在详情数据就绪后恢复。
  const bodyScrollRef = useRef<HTMLDivElement | null>(null)
  const { onScroll: onBodyScroll } = useViewMemory('matter', loadedMatter?.id ?? null, {
    scrollRef: bodyScrollRef,
    ready: loadedMatter !== null
  })
  const openItemId = openTask?.matterPublicId === matterId ? openTask.itemId : null
  const openItem = (item: MatterItem | null): void =>
    setOpenTask(item && { matterPublicId: matterId, itemId: item.id, title: item.title })
  // 展开的任务被删掉，或在别处改了标题：对话里的标记跟着变。
  const openRow = loadedMatter ? detail.data?.items?.find((item) => item.id === openItemId) : null
  const openRowTitle = openRow?.deleted_at === null ? openRow.title : null
  useEffect(() => {
    if (!loadedMatter || openItemId === null) return
    if (openRowTitle === null) setOpenTask(null)
    else useMatterWorkspace.getState().renameOpenTask(openRowTitle)
  }, [loadedMatter, openItemId, openRowTitle, setOpenTask])
  useEffect(() => () => useMatterWorkspace.getState().dropChatTask(), [])
  // 要滚过去的任务可能在收起的「已完成」里，等它画出来再滚。
  const focusTaskRef = useRef<number | null>(null)
  useEffect(() => {
    if (focusTaskRef.current !== null && focusTask(focusTaskRef.current, 'center')) {
      focusTaskRef.current = null
    }
  })
  // 切标签/换事项时正文一次淡入（EmailDetail B2 的 fromTo 先例：终点显式 =1，快速连切
  // 打断也收敛到不透明；reduced-motion 短路）。
  useGSAP(
    () => {
      if (reduceMotion) return
      const el = bodyScrollRef.current
      if (!el) return
      gsap.fromTo(el, { autoAlpha: 0 }, { autoAlpha: 1, duration: DUR.fast, overwrite: 'auto' })
    },
    { dependencies: [matterId, reduceMotion], scope: bodyScrollRef }
  )
  // 打开着的弹层和编辑面只属于原来那条事项：留到下一条上，里面的操作就写错了对象。
  // 要排在下面处理 initialReviewId 之前，否则会把随切换一起要求打开的提案关掉。
  const [openSurfacesFor, setOpenSurfacesFor] = useState(matterId)
  if (openSurfacesFor !== matterId) {
    setOpenSurfacesFor(matterId)
    setBriefEdit(0)
    setProgressComposerOpen(readMatterEditDraft(progressDraftKey(matterId, 'new')) !== undefined)
    setStatusOpen(false)
    setWaitingEditing(false)
    setDeleteOpen(false)
    setDrawerSnapshot(null)
    setReviewId(null)
    setOverlayRunId(null)
  }
  const selectedUpdate = useQuery({
    queryKey: [...qk.matters.detail(matterId), 'update', reviewId],
    queryFn: () => api.getUpdate(matterId, reviewId as number),
    enabled: reviewId != null
  })
  // 没打开就清掉选中：reviewId 不变的话，再点同一条提案不会重新请求。
  const [reviewOpenError, setReviewOpenError] = useState<Error | null>(null)
  if (selectedUpdate.isLoadingError) {
    setReviewOpenError(selectedUpdate.error)
    setReviewId(null)
  }
  useEffect(() => {
    if (reviewOpenError === null) return
    // 用 i18n.t 而不是 t：后者随语言变，切换语言会把同一条失败再提示一遍。
    toastMatterFailure(i18n.t('matters.review.openFailed'), reviewOpenError, i18n.t)
  }, [i18n, reviewOpenError])

  const [prevReviewId, setPrevReviewId] = useState(reviewId)
  if (prevReviewId !== reviewId) {
    setPrevReviewId(reviewId)
    setReviewError(null)
  }

  const [prevInitialReviewId, setPrevInitialReviewId] = useState<number | null>(null)
  if (initialReviewId != null && initialReviewId !== prevInitialReviewId) {
    setPrevInitialReviewId(initialReviewId)
    setReviewId(initialReviewId)
  } else if (initialReviewId == null && prevInitialReviewId !== null) {
    setPrevInitialReviewId(null)
  }
  // 审阅弹窗下面同时展开这份提案所在的那一行。焦点留给弹窗。
  const reviewReady = initialReviewId != null && loadedMatter !== null
  useEffect(() => {
    if (!reviewReady) return
    decisionsRef.current?.open(`proposal:${initialReviewId}`, { focus: false })
    onReviewOpened?.()
  }, [initialReviewId, onReviewOpened, reviewReady])

  const pushUndoToast = useMatterUndoToast()

  const {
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
  } = useMatterDetailMutations({
    matterId,
    matter,
    updates,
    reviewId,
    setDeleteOpen,
    setReviewId,
    setReviewError,
    onRemoved,
    onLifecycleLeave,
    onLifecycleUndone,
    pushUndoToast
  })

  const saving = (...fields: (keyof MatterPatchInput)[]): boolean =>
    patch.isPending && fields.some((field) => field in patch.variables)
  // 用 mutateAsync：几项可以同时在保存，mutate 的单次回调只对最后发起的那一次生效。
  // 失败提示在 patch 的 onError 里。
  const savePatch = (
    input: MatterPatchInput,
    onSaved?: (result: MatterMutationResult) => void
  ): void => {
    patch.mutateAsync(input).then(onSaved, () => undefined)
  }
  // 新加的完成标志单独计数：期间再存别的字段，patch.variables 就换成那一次，saving 判不出来。
  const [goalCheckAdds, setGoalCheckAdds] = useState(0)
  const addGoalCheck = (
    goal_checks: MatterPatchInput['goal_checks'],
    onSaved?: (result: MatterMutationResult) => void
  ): void => {
    setGoalCheckAdds((count) => count + 1)
    patch
      .mutateAsync({ goal_checks })
      .then(onSaved, () => undefined)
      .finally(() => setGoalCheckAdds((count) => count - 1))
  }

  const openAddItem = (): void => addInputRef.current?.focus()
  const openPanel = (next: MatterPanel | null): void => {
    const previous = panel
    setPanel(next)
    setBriefEdit(0)
    // 写了一半的进展留着，下次打开接着写。
    if (readMatterEditDraft(progressDraftKey(matterId, 'new')) === undefined) {
      setProgressComposerOpen(false)
    }
    if (next === null && previous !== null) {
      document.querySelector<HTMLElement>(`[data-panel-entry="${previous}"]`)?.focus()
    }
  }
  const openProgressComposer = (): void => {
    openPanel('progress')
    setProgressComposerOpen(true)
  }
  // updates 从新到旧，先审最早的一份。
  const oldestUpdate = updates.at(-1)
  // 决策队列只列没过期、事项还活跃的待审提案：其余提案永远没有卡，直接打开审阅弹窗
  const revealProposal = (updateId: number): void => {
    const stale = updates.find((update) => update.id === updateId)?.is_stale === true
    if (stale || !matterIsLive) setReviewId(updateId)
    else decisionsRef.current?.open(`proposal:${updateId}`)
  }
  const reviewOldest = (): void => {
    if (oldestUpdate) revealProposal(oldestUpdate.id)
  }
  const openAgentConfig = (): void => useMatterWorkspace.setState({ agentConfigFor: matterId })

  const revealItem = (itemId: number): void => {
    const item = items.find((row) => row.id === itemId && row.deleted_at === null)
    if (!item) {
      toastInfo(t('matters.tasks.notFound'))
    } else if (isTaskKind(item.kind)) {
      focusTaskRef.current = itemId
      openItem(item)
    } else {
      openPanel('progress')
    }
  }
  const requestedItemRef = useRef(revealItem)
  useEffect(() => {
    requestedItemRef.current = revealItem
  })
  const itemReady = initialItemId !== null && loadedMatter !== null
  useEffect(() => {
    if (!itemReady || initialItemId === null) return
    requestedItemRef.current(initialItemId)
    onItemOpened?.()
  }, [initialItemId, itemReady, onItemOpened])

  // Esc 一次退一层：输入框、菜单、弹窗先收它们自己，再收右侧面板，再收展开的任务。
  const stepBack = (): boolean => {
    if (panel !== null) openPanel(null)
    else if (chatVisible && !wide) hideChatModal()
    else if (openItemId !== null) openItem(null)
    else if (!decisionsRef.current?.closeCard()) return false
    return true
  }
  const stepBackRef = useRef(stepBack)
  useEffect(() => {
    stepBackRef.current = stepBack
  })
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      if (isEditableTarget(event.target) || matterKeysYield(event.target)) return
      if (decisionOwnsKey(event)) return
      if (stepBackRef.current()) event.preventDefault()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  /** 发起一次无人值守跟进 run，产出待审提案。 */
  const startFollowUpRun = (onStarted?: () => void): void => {
    if (!loadedMatter) return
    startRun.mutate(
      { expectedVersion: loadedMatter.version },
      {
        onSuccess: (result) => {
          setOverlayRunId(result.run.id)
          onStarted?.()
          if (result.coalesced) toastInfo(t('matters.runs.coalesced'))
        },
        onError: (error) => {
          const title = t('matters.runs.startFailed')
          if (isMatterStaleError(error)) {
            toastFailure({ title, error, t, detail: t('matters.runs.startConflict') })
          } else {
            toastMatterFailure(title, error, t)
          }
        }
      }
    )
  }

  useMatterDetailShortcuts({
    enabled: loadedMatter !== null,
    live: matterIsLive,
    hasProposal: updates.length > 0,
    tasksOnly: inbox,
    onStatus: () => setStatusOpen(true),
    onProgress: openProgressComposer,
    onAddItem: openAddItem,
    onReview: reviewOldest,
    trashable: loadedMatter?.deleted_at === null,
    onArchive: () => transition.mutate('archive'),
    onTrash: () => transition.mutate('trash')
  })

  useRegisterPaletteCommands(
    'matter',
    [
      {
        id: 'changeStatus',
        label: t('palette.commands.changeMatterStatus'),
        keywords: ['change status', '改状态 更改事项状态'],
        icon: Tag,
        shortcut: 'mattersStatus',
        enabled: !inbox,
        run: () => setStatusOpen(true)
      },
      {
        id: 'reviewProposal',
        label: t('palette.commands.reviewProposal'),
        keywords: ['review proposal', '审阅提案'],
        icon: Sparkles,
        shortcut: 'mattersReview',
        enabled: updates.length > 0,
        run: reviewOldest
      },
      {
        id: 'addItem',
        label: t('palette.commands.addItem'),
        keywords: ['add action item todo', '添加条目 行动项'],
        icon: Plus,
        shortcut: 'mattersAddItem',
        enabled: matterIsLive,
        run: openAddItem
      },
      {
        id: 'addProgress',
        label: t('palette.commands.addProgress'),
        keywords: ['note progress log', '记一笔 记进展'],
        icon: Pencil,
        shortcut: 'mattersProgress',
        enabled: !inbox && matterIsLive,
        run: openProgressComposer
      },
      {
        id: 'noteWaiting',
        label: t('palette.commands.noteWaiting'),
        keywords: ['waiting on reason', '在等什么 等待原因'],
        icon: Hourglass,
        enabled: !inbox && matterIsLive,
        run: () => setWaitingEditing(true)
      },
      {
        id: 'runFollowUp',
        label: t('palette.commands.runFollowUp'),
        keywords: ['run follow-up agent', '运行跟进'],
        icon: RotateCcw,
        enabled: !inbox && matterAgentEnabled && matterIsLive && !activeRun && !startRun.isPending,
        run: () => startFollowUpRun()
      },
      {
        id: 'followUpRules',
        label: t('palette.commands.followUpRules'),
        keywords: ['follow-up rules schedule trigger', '跟进规则 触发'],
        icon: SlidersHorizontal,
        enabled: !inbox && matterAgentEnabled,
        run: openAgentConfig
      },
      {
        id: 'archive',
        label: t('palette.commands.archiveMatter'),
        keywords: ['archive', '归档'],
        icon: Archive,
        shortcut: 'mattersArchive',
        enabled: !inbox && matterIsLive,
        run: () => transition.mutate('archive')
      },
      {
        id: 'unarchive',
        label: t('palette.commands.unarchiveMatter'),
        keywords: ['unarchive reopen', '取消归档'],
        icon: RotateCcw,
        enabled: loadedMatter?.deleted_at === null && loadedMatter.archived_at !== null,
        run: () => transition.mutate('reopen')
      },
      {
        id: 'trash',
        label: t('palette.commands.trashMatter'),
        keywords: ['trash delete', '删除 废纸篓'],
        icon: Trash2,
        shortcut: 'mattersTrash',
        enabled: !inbox && loadedMatter?.deleted_at === null,
        run: () => transition.mutate('trash')
      },
      {
        id: 'restore',
        label: t('palette.commands.restoreMatter'),
        keywords: ['restore undelete', '恢复 废纸篓'],
        icon: RotateCcw,
        enabled: loadedMatter !== null && loadedMatter.deleted_at !== null,
        run: () => transition.mutate('restore')
      },
      {
        id: 'askAi',
        label: t('palette.commands.askAi'),
        keywords: ['ask ai chat assistant', '问 AI 对话'],
        icon: Sparkles,
        run: () => {
          if (!loadedMatter) return
          openMatterChat({
            id: loadedMatter.id,
            publicId: loadedMatter.public_id,
            title: loadedTitle
          })
        }
      }
    ],
    {
      title: t('palette.context.matter', { title: loadedTitle }),
      enabled: loadedMatter !== null
    }
  )

  // task 08-20 P0-2 —— 第一次进来（没有上一条可留）出骨架，不再是一行「加载中」文字。
  if (!matter && detail.isError) {
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-1">
        <QueryErrorState
          title={t('matters.detail.loadFailedTitle')}
          hint={t('matters.detail.loadFailedHint')}
          retryLabel={t('common.reload')}
          onRetry={() => void detail.refetch()}
          error={detail.error}
          className="pb-0"
        />
        <Button variant="ghost" size="sm" onClick={onBack}>
          {t('matters.shell.backToList')}
        </Button>
      </div>
    )
  }
  if (!matter) return <MatterDetailSkeleton />
  const changeStatus = (status: MatterStatus): void =>
    setFields({ status }, (result) =>
      pushUndoToast(
        t('matters.toast.statusChanged', {
          title: matter.title,
          status: t(`matters.status.${status}`)
        }),
        result,
        matterId
      )
    )

  /**
   * 「在对话中跟进」把一条跟进指令作为普通用户消息递进右边的对话。
   *
   * 🔴 与它相邻的 `startFollowUpRun`（无人值守 headless run）**有意留着**：定时触发走它，失效
   * 提案上的「重新跑一轮」也走它 —— 那颗按钮要的正是一份**新提案**，换成对话就把审阅闭环断了。
   */
  const startFollowUpChat = (): void => {
    startMatterChatWithPrompt(
      { id: matter.id, publicId: matter.public_id, title: matter.title },
      t('matters.runs.runNowPrompt', { title: matter.title, publicId: matter.public_id })
    )
  }

  const openReviewSource = (resourceId: number): void => {
    const item = resources.data?.find((candidate) => candidate.resource.id === resourceId)
    if (!item) return
    const target = resolveMatterCitationTarget(item)
    setReviewId(null)
    if (target.kind === 'email') {
      // navTarget：跨域跳转目标可能不在收件箱列表里，不豁免会被 active-reset 抢走
      //（08-27 标签工作区起被抢 = 刚开出来的邮件标签被 replace 成第一封）。
      setActiveEmail(target.emailId, { navTarget: true })
      void navigate({ to: '/' })
      return
    }
    setDrawerSnapshot(target.item)
  }
  const schedule = parseMatterSchedule(matter.schedule_json)
  const scheduleLabel = schedule ? sentenceText(t, i18n.language || 'zh-CN', schedule.rule) : null
  const nextRun = schedule
    ? preview(schedule.rule, schedule.timezone, schedule.anchor, now, 1).find(
        (entry) => entry.kind === 'run'
      )
    : null
  // 跟进 Agent 自 0811 起是内置的，profile 可为空 ⇒ `agent_enabled` 才是绑定与否的权威。
  const agentBound = matter.agent_enabled === true || matter.agent_enabled === 1
  const followUpLabel = agentBound
    ? `${
        profiles.find((profile) => profile.id === matter.agent_profile_id)?.title ??
        t('matters.agentBinding.title')
      } · ${scheduleLabel ?? t('matters.runs.manual')}${
        nextRun && nextRun.kind === 'run'
          ? ` · ${t('matters.agentBinding.next')} ${formatMatterDateTime(nextRun.utcMs, i18n.language)}`
          : ''
      }`
    : t('matters.detail.agentUnbound')

  const setStatus = (status: MatterStatus): void => {
    changeStatus(status)
    // 改成「等待中」却没写在等什么：直接把等待原因的输入框打开。
    if (status === 'waiting' && waitingContextText(matter.waiting_context) === null) {
      setWaitingEditing(true)
    }
  }
  const setDue = (due_at: number | null): void =>
    setFields({ due_at }, (result) => {
      if (due_at === null) pushUndoToast(t('matters.detail.dueCleared'), result, matterId)
    })
  const goalChecks = matter.goal_checks ?? []
  const isInbox = matter.builtin === 'inbox'
  const goalReached = goalChecks.length > 0 && goalChecks.every((check) => check.done)
  const pinnedCount = resourceItems.filter((item) => item.link.pinned).length
  const openItemCount = items.filter(
    (item) => item.deleted_at === null && item.status !== 'done' && item.status !== 'canceled'
  ).length
  const progressCount =
    progress.length +
    items.filter((item) => item.deleted_at === null && !isTaskKind(item.kind)).length
  const panelEntries: MatterPanelEntry[] = [
    {
      id: 'resources',
      count: resources.data === undefined ? null : resourceItems.length,
      suggested: hasSuggestedResources,
      failed: resourcesFailed
    },
    {
      id: 'stakeholders',
      count: stakeholders.data === undefined ? null : stakeholderItems.length,
      failed: stakeholdersFailed
    },
    { id: 'progress', count: progressCount },
    { id: 'brief', count: null },
    ...(matterAgentEnabled
      ? [{ id: 'runs' as const, count: runsQuery.data === undefined ? null : runs.length }]
      : [])
  ]
  const editTaskItem = (
    item: MatterItem,
    change: { title?: string; description?: string | null }
  ): Promise<unknown> => editItem.mutateAsync({ item, change })
  const loadFailure = (
    query: typeof resources | typeof stakeholders,
    failed: boolean
  ): { error: unknown; retrying: boolean; retry(): void } | null =>
    failed
      ? { error: query.error, retrying: query.isFetching, retry: () => void query.refetch() }
      : null
  // 收集箱没有右侧面板。事项助手关掉时没有运行记录：面板停在那一块也不显示。
  const shownPanel = isInbox || (panel === 'runs' && !matterAgentEnabled) ? null : panel
  const locale = i18n.language || 'zh-CN'

  return (
    // relative：窄窗口里右侧面板浮在这一块上面。
    <div
      className={cn(
        'relative flex h-full min-w-0 transition-opacity duration-fast',
        // 占位期（显示的还是上一条事项）：压暗一档表示「在换了」，并**冻结交互** ——
        // 此刻 `matterId` 已是新的、`matter.version` 还是旧的，任何一次写都会带着这对
        // 不匹配的组合发出去。等新数据到达自然解冻（一般一两百毫秒）。
        detail.isPlaceholderData && 'pointer-events-none opacity-60'
      )}
      // 上面那条只挡鼠标；这条让停在编辑框里的焦点也离开。
      inert={detail.isPlaceholderData || undefined}
      aria-busy={detail.isPlaceholderData || undefined}
    >
      <article className="flex h-full min-w-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center gap-1 px-3">
          {/* 窄布局（≤880px 单列，断点跟随 MattersWorkspace 的 `WORKSPACE_STACKED_QUERY`）下清单列
              被藏起，这个箭头是回列表的唯一出口。 */}
          <HoverTip asChild text={t('matters.shell.backToList')} side="bottom">
            <button
              type="button"
              onClick={onBack}
              aria-label={t('matters.shell.backToList')}
              className="hidden size-8 place-items-center rounded-[var(--r-ctl)] text-ink-fg-1 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 max-[880px]:grid"
            >
              <ArrowLeft size={16} />
            </button>
          </HoverTip>
          {showNavigation ? (
            <MatterPrevNext
              current={navigationIndex + 1}
              total={navigationTotal}
              previousLabel={t('matters.detail.previousMatter')}
              nextLabel={t('matters.detail.nextMatter')}
              canPrevious={canNavigatePrevious}
              canNext={canNavigateNext}
              onPrevious={handlePreviousMatter}
              onNext={handleNextMatter}
            />
          ) : null}
          <span aria-hidden className="flex-1" />
          {isInbox ? null : matter.status === 'done' ? (
            <span className="px-2 text-meta text-ok">{t('matters.page.done')}</span>
          ) : matterIsLive ? (
            // 完成标志都做到了，这一步才是主按钮。
            <Button
              type="button"
              size="sm"
              variant={goalReached ? 'default' : 'ghost'}
              pending={saving('status')}
              onClick={() => setStatus('done')}
            >
              {t('matters.page.markDone')}
            </Button>
          ) : null}
          {!chatVisible ? (
            <HoverTip
              asChild
              text={t('matters.page.openChat')}
              shortcut="openAiPanel"
              side="bottom"
            >
              <button
                type="button"
                onClick={toggleChatModal}
                aria-label={t('matters.page.openChat')}
                className="inline-flex size-8 items-center justify-center rounded-[var(--r-ctl)] text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
              >
                <MessageSquareIcon size={16} />
              </button>
            </HoverTip>
          ) : null}
          {isInbox ? null : (
            <MatterMoreMenu
              key={matter.public_id}
              matter={matter}
              now={now}
              statusOpen={statusOpen}
              onStatusOpenChange={setStatusOpen}
              onStatus={setStatus}
              onPriority={(priority) => setFields({ priority })}
              onType={(matter_type) => savePatch({ matter_type })}
              onDue={setDue}
              renderTags={(close) => (
                <MatterTagPickerPanel
                  selectedTags={matter.tags}
                  tagDefinitions={tagItems}
                  onDone={close}
                  onChange={(tags) => setFields({ tags })}
                  // 名字进 matter.tags；选了非默认样式才写定义行（`upsert_tag_style` 服务端就是
                  // upsert，行不存在会建）。样式写失败不拦标签本身，仍可去管理器里补。
                  onCreate={(name, color, shape) => {
                    setFields({ tags: [...matter.tags, name] })
                    if (color !== MATTER_TAG_DEFAULT_COLOR || shape !== MATTER_TAG_DEFAULT_SHAPE) {
                      api
                        .setTagStyle(
                          name,
                          { color, shape },
                          { reason: 'user_updated_matter_tag_style' }
                        )
                        .then(() =>
                          queryClient.invalidateQueries({ queryKey: MATTER_TAGS_QUERY_KEY })
                        )
                        .catch((error: unknown) =>
                          toastMatterFailure(t('matters.toast.saveFailed'), error, t)
                        )
                    }
                  }}
                  onManage={() => setTagManagerOpen(true)}
                />
              )}
              onWaiting={() => setWaitingEditing(true)}
              assistant={
                matterAgentEnabled
                  ? {
                      rulesLabel: followUpLabel,
                      running: Boolean(activeRun) || startRun.isPending,
                      onFollowUpChat: startFollowUpChat,
                      onRun: () => startFollowUpRun(),
                      onRules: openAgentConfig
                    }
                  : null
              }
              onLifecycle={(operation) => transition.mutate(operation)}
              onPermanentDelete={() => setDeleteOpen(true)}
              onCopyId={() => {
                navigator.clipboard.writeText(matter.public_id).then(
                  () => toastSuccess(t('matters.more.idCopied', { id: matter.public_id })),
                  (error: unknown) => toastMatterFailure(t('matters.more.copyFailed'), error, t)
                )
              }}
            />
          )}
        </div>

        <div
          ref={bodyScrollRef}
          className="min-h-0 flex-1 overflow-y-auto scrollbar-thin"
          onScroll={(e) => onBodyScroll(e.currentTarget.scrollTop)}
        >
          <div className="mx-auto w-full max-w-[776px] px-10 pb-[72px] pt-2 max-[1180px]:px-7">
            {isInbox ? (
              <h1 className="mb-3.5 text-subj font-semibold text-ink-fg">
                {matterTitle(matter.title, matter.builtin, t)}
              </h1>
            ) : (
              <>
                {/* 归档和废纸篓里的事项在正文里说清楚，并给出恢复。 */}
                <MatterLifecycleBanner
                  matter={matter}
                  busy={transition.isPending}
                  now={now}
                  locale={locale}
                  onRestore={() =>
                    transition.mutate(matter.deleted_at !== null ? 'restore' : 'reopen')
                  }
                />
                <MatterHeader
                  key={`${matter.public_id}:header`}
                  matter={matter}
                  now={now}
                  stakeholders={stakeholderItems}
                  isSaving={saving}
                  goalCheckAdding={goalCheckAdds > 0}
                  waitingEditing={waitingEditing}
                  onWaitingEditingChange={setWaitingEditing}
                  onSave={savePatch}
                  onDue={setDue}
                  onWaitingSave={(waiting_context, onSaved) =>
                    savePatch({ waiting_context }, (result) => {
                      onSaved?.()
                      if (waiting_context === null) {
                        pushUndoToast(t('matters.detail.waitingCleared'), result, matterId)
                      }
                    })
                  }
                  onGoalChecksAdd={addGoalCheck}
                  onGoalChecksToggle={(goal_checks) => setFields({ goal_checks })}
                  onGoalCheckRemove={(goal_checks) =>
                    setFields({ goal_checks }, (result) =>
                      pushUndoToast(t('matters.state.goalCheckDeleted'), result, matterId)
                    )
                  }
                  onRegenerate={matterAgentEnabled ? () => startFollowUpRun() : undefined}
                  regenerating={Boolean(activeRun) || startRun.isPending}
                  panels={panelEntries}
                  activePanel={shownPanel}
                  onPanel={(next) => openPanel(next === panel ? null : next)}
                  onWriteGoal={() => {
                    openPanel('brief')
                    setBriefEdit((count) => count + 1)
                  }}
                />
              </>
            )}
            {updatesFailed ? (
              <QueryErrorState
                className="mt-5"
                title={t('matters.error.proposalsTitle')}
                error={updatesSource.error}
                retrying={updatesSource.isFetching}
                onRetry={() => void updatesSource.refetch()}
              />
            ) : null}
            {/* 派发记录没读出来时不能当成「还没派发」：照常显示任务，但先说清楚。 */}
            {dispatchesQuery.isError && dispatchesQuery.data === undefined ? (
              <QueryErrorState
                className="mt-5"
                title={t('matters.error.dispatchesTitle')}
                error={dispatchesQuery.error}
                retrying={dispatchesQuery.isFetching}
                onRetry={() => void dispatchesQuery.refetch()}
              />
            ) : null}
            {/* 按显示中的事项重新挂载：编辑到一半的任务和输入框里的字不能带到下一条。 */}
            <div key={`${matter.public_id}:tasks`} className="-mx-2.5 mt-1">
              <MatterTaskList
                matterId={matter.public_id}
                inbox={isInbox}
                items={items}
                stakeholders={stakeholderItems}
                resources={resourceItems}
                dispatches={dispatchesQuery.data ?? EMPTY_DISPATCHES}
                dispatchesLoading={dispatchesQuery.isLoading}
                runSteps={runStepsByDispatch}
                agentProfiles={profilesQuery.data ?? EMPTY_AGENT_PROFILES}
                // 派发就是跑一轮 headless run，事项助手关着的时候画派发入口，派出去永远不动。
                dispatchEnabled={matterAgentEnabled}
                now={now}
                locale={locale}
                busyItemIds={busyItemIds}
                openItemId={openItemId}
                onOpenItem={openItem}
                canAdd={matterIsLive}
                addInputRef={addInputRef}
                onAdd={(input) => addItem.mutateAsync(input)}
                onToggle={toggleItem}
                onEdit={editTaskItem}
                onDelete={(item) => removeItem.mutate(item)}
                onOpenResource={setDrawerSnapshot}
                onSetItemProfile={(item, profile) => setItemProfile.mutate({ item, profile })}
                onOpenReview={setReviewId}
                decisionsRef={decisionsRef}
              />
              {isInbox ? null : (
                <MatterRecentProgress
                  progress={progress}
                  items={items}
                  now={now}
                  locale={locale}
                  onAdd={matterIsLive ? openProgressComposer : undefined}
                  onOpenAll={() => openPanel('progress')}
                />
              )}
            </div>
          </div>
        </div>

        <MatterTagManagerModal
          open={tagManagerOpen}
          tags={tagItems}
          onOpenChange={setTagManagerOpen}
        />

        <MatterDeleteDialog
          open={deleteOpen}
          publicId={matter.public_id}
          pending={permanentDelete.isPending}
          onClose={() => setDeleteOpen(false)}
          onDelete={(confirmation) => permanentDelete.mutate(confirmation)}
        />
      </article>
      {shownPanel ? (
        <MatterSidePanel
          title={t(`matters.page.panels.${shownPanel}`)}
          onClose={() => openPanel(null)}
        >
          {/* 编辑中的内容不能带到下一条事项。 */}
          <div key={`${matter.public_id}:${shownPanel}:${briefEdit}`}>
            {shownPanel === 'resources' ? (
              <MatterResourcesPanel
                matter={matter}
                resources={resourceItems}
                loadFailure={loadFailure(resources, resourcesFailed)}
                onOpenResource={setDrawerSnapshot}
                onTogglePin={(item) => toggleResourcePin.mutate(item)}
                onChanged={() => void refresh()}
              />
            ) : shownPanel === 'stakeholders' ? (
              <MatterStakeholdersPanel
                matter={matter}
                resources={resourceItems}
                stakeholders={stakeholderItems}
                loadFailure={loadFailure(stakeholders, stakeholdersFailed)}
                onChanged={() => void refresh()}
              />
            ) : shownPanel === 'progress' ? (
              <MatterProgressLane
                matterId={matterId}
                matterVersion={matter.version}
                entries={progress}
                items={items}
                busyItemIds={busyItemIds}
                events={timeline}
                locale={locale}
                composerOpen={progressComposerOpen}
                onComposerOpenChange={setProgressComposerOpen}
                onRenameItem={(item, title) => editTaskItem(item, { title })}
                onDeleteItem={(item) => removeItem.mutate(item)}
              />
            ) : shownPanel === 'brief' ? (
              <MatterBriefPanel
                matter={matter}
                saving={saving('background', 'goal')}
                startEditing={briefEdit > 0}
                onSave={savePatch}
              >
                <MatterContextScope
                  openItems={openItemCount}
                  stakeholderCount={stakeholdersFailed ? null : stakeholderItems.length}
                  pinnedCount={resourcesFailed ? null : pinnedCount}
                />
              </MatterBriefPanel>
            ) : runsQuery.isError && runsQuery.data === undefined ? (
              <QueryErrorState
                title={t('matters.runs.loadFailed')}
                error={runsQuery.error}
                retrying={runsQuery.isFetching}
                onRetry={() => void runsQuery.refetch()}
              />
            ) : runsQuery.isPending ? (
              <PickerLoading />
            ) : (
              <MatterRunsPane
                runs={runs}
                updates={updates}
                onReview={revealProposal}
                onCancel={(runId) => cancelRun.mutate(runId)}
              />
            )}
          </div>
        </MatterSidePanel>
      ) : null}
      {loadedMatter && agentConfigOpen ? (
        <MatterAgentConfigModal
          matter={loadedMatter}
          runs={runs}
          profiles={profiles}
          onPatch={(input, expectedVersion) =>
            patchAgentConfig.mutateAsync({ input, expectedVersion })
          }
          onClose={() => closeAgentConfig(matterId)}
          onReopen={() => reopenAgentConfig(matterId)}
        />
      ) : null}
      <ResourceDrawer
        open={drawerItem !== null}
        matterId={matterId}
        matterVersion={matter.version}
        item={drawerItem}
        onClose={() => setDrawerSnapshot(null)}
        onChanged={() => void refresh()}
      />
      {overlayRun ? (
        <RunOverlay
          run={overlayRun}
          update={updates.find((item) => item.agent_run_id === overlayRun.id)}
          onReview={revealProposal}
          onClose={() => setOverlayRunId(null)}
        />
      ) : null}
      {selectedUpdate.data ? (
        <MatterUpdateReview
          key={selectedUpdate.data.id}
          matter={matter}
          update={selectedUpdate.data}
          resources={resourceItems}
          busy={reviewMutation.isPending}
          error={reviewError}
          onClose={() => setReviewId(null)}
          onAccept={(payload) => reviewMutation.mutate({ kind: 'accept', payload })}
          onReject={(payload) => reviewMutation.mutate({ kind: 'reject', payload })}
          onOpenResource={openReviewSource}
          // 提案失效后的出口：直接再跑一轮并关掉这张已作废的审阅面。
          onRerun={() => startFollowUpRun(() => setReviewId(null))}
          rerunBusy={startRun.isPending}
        />
      ) : null}
    </div>
  )
}
