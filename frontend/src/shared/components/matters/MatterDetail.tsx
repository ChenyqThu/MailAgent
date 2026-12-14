import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  Archive,
  ArrowLeft,
  Hourglass,
  Loader2,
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
  MatterAttentionSignal,
  MatterItemDispatch,
  MatterItemKind,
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
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import type { PopmenuItem } from '@shared/components/ui/Popmenu'
import { useEnterAnimation } from '@shared/hooks/useEnterAnimation'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useFocusTrap } from '@shared/hooks/useFocusTrap'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { useNowTick } from '@shared/hooks/useNowTick'
import { useViewMemory } from '@shared/hooks/useViewMemory'
import { cn } from '@shared/lib/cn'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { DUR, gsap, useGSAP } from '@shared/lib/gsap'
import { formatMatterAgo, formatMatterDateTime } from '@shared/lib/matterDerive'
import { qk } from '@shared/lib/queryKeys'
import { useActiveEmail } from '@shared/state/active-email'
import { openMatterChat, startMatterChatWithPrompt } from '@shared/state/ai-chat-panel'
import { setObjectTabTitle } from '@shared/state/tab-workspace-bridge'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastInfo } from '@shared/state/toast'

import { AddItemModal } from './AddItemModal'
import { AttnBand } from './attention'
import {
  useMatterAgentProfiles,
  useMatterAttention,
  useMatterFlags,
  useMatterItemDispatches,
  useMatterPendingUpdates,
  useMatterRuns,
  useMattersApi,
  useStartMatterRun
} from './hooks'
import { MatterAgentConfigModal } from './MatterAgentConfigModal'
import { MatterContextTab } from './MatterContextTab'
import { MatterProgressLane } from './MatterProgressLane'
import { MatterRunsPane } from './MatterRunsPane'
import { MatterDetailSkeleton } from './MatterSkeleton'
import { MatterTagManagerModal } from './MatterTagManagerModal'
import { MatterTagChip } from './MatterTagMarker'
import { MatterTagPicker } from './MatterTagPicker'
import { MatterUpdateReview } from './MatterUpdateReview'
import { parseMatterSchedule } from './matterSchedule'
import { isDialogEscape, isEnterKey } from './matterKeys'
import { isMatterStaleError } from './matterMutation'
import { matterDetailQueryOptions } from './matterDetailQuery'
import { registerMatterIdentity } from './matterTabIdentity'
import {
  listMatterTagsSafely,
  MATTER_TAGS_QUERY_KEY,
  matterTagMap,
  mergeMatterTagDefinitions,
  resolveMatterTag
} from './matterTags'
import { MATTER_DETAIL_TAB_ICONS } from './matterVocab'
import { resolveMatterCitationTarget } from './navigation'
import { ResourceDrawer } from './ResourceDrawer'
import { RunOverlay } from './RunOverlay'
import { useMatterDetailShortcuts } from './useMatterShortcuts'
import { useMatterWorkspace } from './matterWorkspaceStore'
import { useMatterUndoToast } from './useMatterUndoToast'
import { toastMatterFailure } from './matterWriteErrorText'
import { SUGGESTION_HIDE_SCOPE, withoutRejectedSuggestions } from './suggestionReject'
import {
  AgentPill,
  DueDateControl,
  HealthMenu,
  MatterLifecycleBanner,
  MatterPrevNext,
  MatterTypeEditor,
  MatterWaitingBar,
  PriorityMenu,
  StatusMenu
} from './detail/MatterDetailControls'
import { GoalCard } from './detail/MatterGoalCard'
import { ItemGroups } from './detail/MatterItemGroups'
import { PickerLoading } from './MatterRelationsSection'
import { progressDraftKey, readMatterEditDraft } from './detail/matterEditDrafts'
import { MatterTitleEditor } from './detail/MatterTitleEditor'
import { StateCard } from './detail/MatterStateCard'
import { useMatterDetailMutations } from './detail/useMatterDetailMutations'
import type { MatterLifecycleReturnCause } from './useMatterLifecycle'
import { waitingContextText } from './detail/waitingContext'

/** 模块级常量 = 引用稳定：`?? []` 每次 render 新建数组，会让下游 memo 全部失效。 */
const EMPTY_DISPATCHES: readonly MatterItemDispatch[] = []
const EMPTY_AGENT_PROFILES: readonly ReportAgentConfig[] = []

interface MatterDetailProps {
  matterId: string
  onBack(): void
  onRemoved(): void
  /** 归档或移入回收站成功后调用，此时清单还没刷新：事项页据此换到相邻的一条。 */
  onLifecycleLeave?(matterId: string): void
  onLifecycleUndone?(matterId: string, cause: MatterLifecycleReturnCause): void
  attentionSignals?: readonly MatterAttentionSignal[]
  onAttentionAction?(
    matterId: string,
    signalId: number,
    action: 'resolved' | 'snoozed' | 'dismissed'
  ): void
  initialReviewId?: number | null
  onReviewOpened?(): void
  navigationMatterIds?: readonly string[]
  onNavigateMatter?(matterId: string): void
}

type DetailTab = 'state' | 'context' | 'timeline' | 'runs'

/** tab 条滑动 indicator 的测量（8px 内缩复刻原每按钮下划线的 `inset-x-2`，见渲染处注释）。
 *  `list.clientLeft` 扣掉容器边框 —— indicator 是 absolute(left:0) 挂在 border-box 内，
 *  rect 差值的参照系却是 border-box 外缘，不扣会整体右偏（同 EmailListHeader 的先例）。 */
function measureTabIndicator(
  list: HTMLElement,
  activeEl: HTMLElement
): { left: number; width: number } {
  const listRect = list.getBoundingClientRect()
  const activeRect = activeEl.getBoundingClientRect()
  const INSET = 8
  return {
    left: activeRect.left - listRect.left - list.clientLeft + INSET,
    width: Math.max(0, activeRect.width - INSET * 2)
  }
}

export function MatterDetail({
  matterId,
  onBack,
  onRemoved,
  onLifecycleLeave,
  onLifecycleUndone,
  attentionSignals = [],
  onAttentionAction = () => undefined,
  initialReviewId = null,
  onReviewOpened,
  navigationMatterIds = [],
  onNavigateMatter
}: MatterDetailProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const api = useMattersApi()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const setActiveEmail = useActiveEmail((state) => state.setActive)
  const [tab, setTab] = useState<DetailTab>('state')
  const [addKind, setAddKind] = useState<MatterItemKind>('action')
  const [addOpen, setAddOpen] = useState(false)
  // 记录框里有没保存的进展时，回到这条事项要接着开着。
  const [progressComposerOpen, setProgressComposerOpen] = useState(
    () => readMatterEditDraft(progressDraftKey(matterId, 'new')) !== undefined
  )
  const [statusOpen, setStatusOpen] = useState(false)
  const [waitingEditing, setWaitingEditing] = useState(false)
  const [tagManagerOpen, setTagManagerOpen] = useState(false)
  const [deleteConfirmation, setDeleteConfirmation] = useState('')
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
  // D7 —— tab 面板的进场（见下方渲染处的说明）。`deps:[tab]` 让每次切 tab 重跑一次。
  const tabPanelAnim = useEnterAnimation<HTMLDivElement>({
    // 用 opacity 不用 autoAlpha：后者先把面板设成 visibility:hidden，⌘K「记一笔」切过来时
    // 输入框刚拿到的焦点会丢。
    from: { opacity: 0, y: 4 },
    duration: DUR.fast,
    deps: [tab]
  })
  // 永久删除确认按模态档 fadeIn + popIn，内容只依赖 `matter`（关闭期间不会塌），进退场都做。
  const { shouldRender: renderDeleteDialog, scopeRef: deleteDialogScopeRef } =
    useExitAnimation<HTMLDivElement>(deleteOpen, {
      card: '[data-anim-card]'
    })
  const { handleTab: handleDeleteTab } = useFocusTrap({
    open: deleteOpen,
    containerRef: deleteDialogScopeRef
  })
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
  const matterAttentionQuery = useMatterAttention(matterId)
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
  const contextCountKnown = resources.data !== undefined && stakeholders.data !== undefined
  const tagItems = useMemo(
    () => mergeMatterTagDefinitions(tagsQuery.data?.items ?? [], matter?.tags ?? []),
    [matter?.tags, tagsQuery.data?.items]
  )
  const tagsByName = useMemo(() => matterTagMap(tagItems), [tagItems])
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
  // 待审提案没读出来时不能当成「没有提案」：审阅入口只在这里。
  const updatesSource = matterIsLive ? updatesQuery : inactiveUpdates
  const updatesFailed = updatesSource.isError && updatesSource.data === undefined
  const detailAttention = matterAttentionQuery.data?.items ?? attentionSignals
  const profiles = profilesQuery.data ?? []
  const activeRun = runs.find(
    (run) => run.lifecycle_state === 'queued' || run.lifecycle_state === 'running'
  )
  const overlayRun = runs.find((run) => run.id === overlayRunId)
  const detailTabs = useMemo(
    () =>
      (
        [
          'state',
          'context',
          'timeline',
          ...(matterAgentEnabled ? (['runs'] as const) : [])
        ] as const
      ).map((value) => ({
        value,
        count:
          value === 'context'
            ? contextCountKnown
              ? resourceItems.length + stakeholderItems.length
              : null
            : value === 'runs'
              ? runsQuery.data === undefined
                ? null
                : runs.length
              : null,
        // 设计 detail.jsx:653 —— 有未确认的 AI 建议资料时，上下文 tab 挂一个 6px `--c-ai` 圆点。
        dot: value === 'context' && hasSuggestedResources,
        failed: value === 'context' && (resourcesFailed || stakeholdersFailed)
      })),
    [
      contextCountKnown,
      hasSuggestedResources,
      matterAgentEnabled,
      resourceItems.length,
      resourcesFailed,
      runs.length,
      runsQuery.data,
      stakeholderItems.length,
      stakeholdersFailed
    ]
  )
  // 轮 5 dogfood 反馈② —— tab 条选中态改测量式滑动 indicator（同 EmailListHeader
  // `.inbox-tab-indicator` 的 GSAP x/width 滑动技法，motion-gsap.md「已落地」清单已登记
  // 这套手法）：共享的一条 `<span>` 量出目标 tab 的位置再 tween 过去，取代此前每个按钮
  // 各自渲染一条静态下划线（切换时旧的直接消失、新的直接出现，结构上不可能有平移）。
  // `fresh` 判据抄同一处的注释：不能用 ref 标志，React StrictMode 的模拟卸载会跑
  // useGSAP cleanup（revert 掉 gsap.set 写的 inline transform）但保留 ref 值。
  // 依赖含 detailTabs（计数 / AI 圆点出现会改变按钮宽度）与 i18n.language（译文换行宽）。
  const tabListRef = useRef<HTMLDivElement | null>(null)
  const tabIndicatorRef = useRef<HTMLSpanElement | null>(null)
  // ResizeObserver 回调只在 mount 时订阅一次（`deps:[]`），闭包会拿到订阅那一刻的 `tab`；
  // 之后每次 tab 切换都把最新值写进这个 ref，回调读 ref 而不是闭包变量（同 EmailListHeader
  // 的 `valueRef` 先例）。
  const tabRef = useRef(tab)
  const tabsId = useId()
  const reduceTabMotion = useReducedMotion()
  useGSAP(
    () => {
      tabRef.current = tab
      const list = tabListRef.current
      const indicator = tabIndicatorRef.current
      if (!list || !indicator) return
      const activeEl = list.querySelector<HTMLElement>(`[data-tab="${tab}"]`)
      if (!activeEl) return
      const { left, width } = measureTabIndicator(list, activeEl)
      const fresh = !indicator.style.transform
      if (fresh || reduceTabMotion) {
        gsap.set(indicator, { x: left, width, autoAlpha: 1 })
        return
      }
      gsap.to(indicator, { x: left, width, autoAlpha: 1, duration: DUR.fast, overwrite: 'auto' })
    },
    { dependencies: [tab, detailTabs, reduceTabMotion, i18n.language], scope: tabListRef }
  )
  // 窗口尺寸变化会移动/改变按钮宽度（fluid 布局），需重量指示器。happy-dom 无
  // ResizeObserver → guarded，测试只断言 DOM 存在，不断言几何。
  useEffect(() => {
    const list = tabListRef.current
    if (!list || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(() => {
      const indicator = tabIndicatorRef.current
      const activeEl = list.querySelector<HTMLElement>(`[data-tab="${tabRef.current}"]`)
      if (!indicator || !activeEl) return
      const { left, width } = measureTabIndicator(list, activeEl)
      gsap.set(indicator, { x: left, width, autoAlpha: 1 })
    })
    ro.observe(list)
    return () => ro.disconnect()
  }, [])

  // ── 08-27 标签工作区（Lane W）────────────────────────────────────────────
  // 🔴 placeholder 期间 detail.data 是**上一条**的（上方 query 头注释），一律以
  // public_id === matterId 收窄后再碰标签面。
  const loadedMatter =
    detail.data?.matter && detail.data.matter.public_id === matterId ? detail.data.matter : null
  // 身份注册（数值 id ↔ public_id）+ 标签标题回填（bridge 同值不写）。
  useEffect(() => {
    if (!loadedMatter) return
    registerMatterIdentity(loadedMatter.id, loadedMatter.public_id)
    if (loadedMatter.title) setObjectTabTitle('matter', loadedMatter.id, loadedMatter.title)
  }, [loadedMatter])
  // 每标签滚动位置：切走时存进标签，切回在详情数据就绪后恢复。
  const bodyScrollRef = useRef<HTMLDivElement | null>(null)
  const { onScroll: onBodyScroll } = useViewMemory('matter', loadedMatter?.id ?? null, {
    scrollRef: bodyScrollRef,
    ready: loadedMatter !== null
  })
  // 切标签/换事项时正文一次淡入（EmailDetail B2 的 fromTo 先例：终点显式 =1，快速连切
  // 打断也收敛到不透明；reduced-motion 短路）。
  useGSAP(
    () => {
      if (reduceTabMotion) return
      const el = bodyScrollRef.current
      if (!el) return
      gsap.fromTo(el, { autoAlpha: 0 }, { autoAlpha: 1, duration: DUR.fast, overwrite: 'auto' })
    },
    { dependencies: [matterId, reduceTabMotion], scope: bodyScrollRef }
  )
  // 打开着的弹层和编辑面只属于原来那条事项：留到下一条上，里面的操作就写错了对象。
  // 要排在下面处理 initialReviewId 之前，否则会把随切换一起要求打开的提案关掉。
  const [openSurfacesFor, setOpenSurfacesFor] = useState(matterId)
  if (openSurfacesFor !== matterId) {
    setOpenSurfacesFor(matterId)
    setAddOpen(false)
    setProgressComposerOpen(readMatterEditDraft(progressDraftKey(matterId, 'new')) !== undefined)
    setStatusOpen(false)
    setWaitingEditing(false)
    setDeleteOpen(false)
    setDeleteConfirmation('')
    setDrawerSnapshot(null)
    setReviewId(null)
    setOverlayRunId(null)
  }
  const selectedUpdate = useQuery({
    queryKey: [...qk.matters.detail(matterId), 'update', reviewId],
    queryFn: () => api.getUpdate(matterId, reviewId as number),
    enabled: reviewId != null
  })
  const reviewOpening = selectedUpdate.isLoading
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
  useEffect(() => {
    if (initialReviewId == null) return
    onReviewOpened?.()
  }, [initialReviewId, onReviewOpened])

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
    renameItem,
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
    deleteConfirmation,
    setAddOpen,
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

  const openAddItem = (): void => {
    setAddKind('action')
    setAddOpen(true)
  }
  const openProgressComposer = (): void => {
    setTab('timeline')
    setProgressComposerOpen(true)
  }
  // updates 从新到旧，先审最早的一份。
  const oldestUpdate = updates.at(-1)
  const reviewOldest = (): void => setReviewId(oldestUpdate?.id ?? null)
  const openAgentConfig = (): void => useMatterWorkspace.setState({ agentConfigFor: matterId })
  const closeDelete = (): void => {
    setDeleteOpen(false)
    setDeleteConfirmation('')
  }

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
        enabled: matterIsLive,
        run: openProgressComposer
      },
      {
        id: 'noteWaiting',
        label: t('palette.commands.noteWaiting'),
        keywords: ['waiting on reason', '在等什么 等待原因'],
        icon: Hourglass,
        enabled: matterIsLive,
        run: () => setWaitingEditing(true)
      },
      {
        id: 'runFollowUp',
        label: t('palette.commands.runFollowUp'),
        keywords: ['run follow-up agent', '运行跟进'],
        icon: RotateCcw,
        enabled: matterAgentEnabled && matterIsLive && !activeRun && !startRun.isPending,
        run: () => startFollowUpRun()
      },
      {
        id: 'followUpRules',
        label: t('palette.commands.followUpRules'),
        keywords: ['follow-up rules schedule trigger', '跟进规则 触发'],
        icon: SlidersHorizontal,
        enabled: matterAgentEnabled,
        run: openAgentConfig
      },
      {
        id: 'archive',
        label: t('palette.commands.archiveMatter'),
        keywords: ['archive', '归档'],
        icon: Archive,
        shortcut: 'mattersArchive',
        enabled: matterIsLive,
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
        enabled: loadedMatter?.deleted_at === null,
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
            title: loadedMatter.title
          })
        }
      }
    ],
    {
      title: t('palette.context.matter', { title: loadedMatter?.title ?? '' }),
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
   * 0813 dogfood #17b —— 详情头的「在对话中跟进」是**开一场对话**（owner：「类似邮件详情页的
   * 创建事项，直接进入 AI Chat 浮窗，输入指令直接进行对话，也好有个记录」）。
   *
   * 唤出 dock 时带上这件事的身份 chip，并把一条跟进指令作为普通用户消息递进去 —— 与邮件工具栏
   * 「AI 调研创建」同一条注入面，不新造第五条路径。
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
  const agentPillLabel = agentBound
    ? `${
        profiles.find((profile) => profile.id === matter.agent_profile_id)?.title ??
        t('matters.agentBinding.title')
      } · ${scheduleLabel ?? t('matters.runs.manual')}${
        nextRun && nextRun.kind === 'run'
          ? ` · ${t('matters.agentBinding.next')} ${formatMatterDateTime(nextRun.utcMs, i18n.language)}`
          : ''
      }`
    : t('matters.detail.agentUnbound')

  const canDelete = deleteConfirmation === matter.public_id
  const moreItems: PopmenuItem[] =
    matter.deleted_at !== null
      ? [
          {
            kind: 'action',
            id: 'restore',
            icon: <RotateCcw size={14} />,
            label: t('matters.actions.restore'),
            onSelect: () => transition.mutate('restore')
          },
          {
            kind: 'action',
            id: 'permanentDelete',
            icon: <Trash2 size={14} />,
            label: t('matters.actions.permanentDelete'),
            tone: 'danger',
            onSelect: () => setDeleteOpen(true)
          }
        ]
      : [
          ...(matterIsLive
            ? [
                {
                  kind: 'action' as const,
                  id: 'noteWaiting',
                  icon: <Hourglass size={14} />,
                  label: t('matters.detail.waitingAdd'),
                  onSelect: () => setWaitingEditing(true)
                }
              ]
            : []),
          matter.archived_at === null
            ? {
                kind: 'action',
                id: 'archive',
                icon: <Archive size={14} />,
                label: t('matters.actions.archive'),
                shortcut: shortcutDisplay('mattersArchive'),
                onSelect: () => transition.mutate('archive')
              }
            : {
                kind: 'action',
                id: 'reopen',
                icon: <RotateCcw size={14} />,
                label: t('matters.actions.restoreArchive'),
                onSelect: () => transition.mutate('reopen')
              },
          {
            kind: 'action',
            id: 'trash',
            icon: <Trash2 size={14} />,
            label: t('matters.actions.trash'),
            shortcut: shortcutDisplay('mattersTrash'),
            tone: 'danger',
            onSelect: () => transition.mutate('trash')
          }
        ]

  const selectTab = (value: DetailTab): void => {
    if (value === tab) return
    setTab(value)
    // 写了一半的进展不随切 tab 收起，切回来接着写。
    if (readMatterEditDraft(progressDraftKey(matterId, 'new')) === undefined) {
      setProgressComposerOpen(false)
    }
  }
  const onTabKeyDown = (event: React.KeyboardEvent): void => {
    const index = detailTabs.findIndex((entry) => entry.value === tab)
    const last = detailTabs.length - 1
    const target =
      event.key === 'ArrowRight'
        ? (index + 1) % detailTabs.length
        : event.key === 'ArrowLeft'
          ? (index + last) % detailTabs.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null
    if (target === null) return
    event.preventDefault()
    const { value } = detailTabs[target]
    selectTab(value)
    tabListRef.current?.querySelector<HTMLElement>(`[data-tab="${value}"]`)?.focus()
  }

  return (
    // `relative` is the containing block for the narrow-layout chat overlay below.
    <div
      className={cn(
        'relative flex h-full min-w-0 bg-ink-0/35 transition-opacity duration-fast',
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
        <header className="border-b border-ink-border px-5 py-4">
          <div className="flex items-start gap-3">
            {/* G-03：窄布局（≤880px 单列，V3-10 起断点跟随 MattersWorkspace 的
                `WORKSPACE_STACKED_QUERY`，两处必须同数）下清单列被藏起，这个箭头是回列表的
                唯一出口 —— 所以它必须有名字（图标按钮无 aria-label 对读屏 = 一个叫 "button"
                的东西）。 */}
            <HoverTip asChild text={t('matters.shell.backToList')}>
              <button
                type="button"
                onClick={onBack}
                aria-label={t('matters.shell.backToList')}
                className="mt-0.5 hidden rounded-[var(--r-ctl)] p-1.5 text-ink-fg-1 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-ink-fg max-[880px]:block"
              >
                <ArrowLeft size={16} />
              </button>
            </HoverTip>
            {/* 按显示中的事项重新挂载：这里每个控件都有自己的编辑态，留着就会写进下一条事项。 */}
            <div key={matter.public_id} className="min-w-0 flex-1">
              {/* 设计 detail.jsx:110/123 的元信息行：`pub · 类型 · 创建于 <相对时间>`，
                  分隔点是内容不是间距。创建时间设计写的是 fmtAgo（相对），不是绝对日期。 */}
              <div className="flex flex-wrap items-center gap-1.5 text-meta text-ink-fg-2">
                <span className="font-mono">{matter.public_id}</span>
                <span aria-hidden className="text-ink-fg-3">
                  ·
                </span>
                <MatterTypeEditor
                  value={matter.matter_type}
                  busy={saving('matter_type')}
                  onChange={(matterType) => savePatch({ matter_type: matterType })}
                />
                <span aria-hidden className="text-ink-fg-3">
                  ·
                </span>
                <span title={formatMatterDateTime(matter.created_at, i18n.language)}>
                  {t('matters.detail.created', {
                    date: formatMatterAgo(matter.created_at, now, i18n.language || 'zh-CN')
                  })}
                </span>
              </div>
              <div className="mt-1 flex min-h-8 items-center gap-1.5">
                <MatterTitleEditor
                  matterId={matter.public_id}
                  title={matter.title}
                  saving={saving('title')}
                  onSave={(title, onSaved) => savePatch({ title }, onSaved)}
                />
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <StatusMenu
                  value={matter.status}
                  open={statusOpen}
                  onOpenChange={setStatusOpen}
                  onChange={(status) => {
                    changeStatus(status)
                    // 改成「等待中」却没写在等什么：直接把等待条的输入框打开。
                    if (
                      status === 'waiting' &&
                      waitingContextText(matter.waiting_context) === null
                    ) {
                      setWaitingEditing(true)
                    }
                  }}
                />
                <HealthMenu value={matter.health} onChange={(health) => setFields({ health })} />
                <PriorityMenu
                  value={matter.priority}
                  onChange={(priority) => setFields({ priority })}
                />
                <DueDateControl
                  value={matter.due_at}
                  now={now}
                  onChange={(due_at) =>
                    setFields({ due_at }, (result) => {
                      if (due_at === null) {
                        pushUndoToast(t('matters.detail.dueCleared'), result, matterId)
                      }
                    })
                  }
                />
                {/* G-08 等待条（设计 detail.jsx:205-209）：waiting_context / 等待中干系人
                    非空时的 warn 色一行，点击就地编辑或清除（DIRECT_PATCH_FIELDS 通道）。 */}
                <MatterWaitingBar
                  waitingContext={matter.waiting_context}
                  stakeholders={stakeholderItems}
                  saving={saving('waiting_context')}
                  editing={waitingEditing}
                  onEditingChange={setWaitingEditing}
                  onSave={(waiting_context, onSaved) =>
                    savePatch({ waiting_context }, (result) => {
                      onSaved?.()
                      if (waiting_context === null) {
                        pushUndoToast(t('matters.detail.waitingCleared'), result, matterId)
                      }
                    })
                  }
                />
              </div>
              {/* 轮 3 #8 —— 跟进 pill **完全独立成行、自然左对齐**：轮 2 曾按设计
                  detail.jsx:210 把它塞进上面那行右对齐（`ml-auto`），owner 打回
                  「表现太奇怪了」——pill 的标签长（profile · 排程 · 下次运行），在
                  flex-wrap 行里右浮会随换行跳位。设计源没有第二种版式，按 owner
                  裁决独立成行（adjudication > 设计稿）。 */}
              {/* 🔴 pill 必须是**按钮**（设计 detail.jsx:163 `onClick={ctx.onOpenAgent}`）：
                  它此前是个纯 <span>，而唯一的跟进配置 UI 在 ≥1400px 才渲染的右栏里 ——
                  窗口小一点就完全没有入口（0812 dogfood「无法切换跟进的方式」）。 */}
              <div className="mt-2 flex items-center">
                <AgentPill
                  bound={agentBound}
                  interactive={matterAgentEnabled}
                  label={agentPillLabel}
                  onOpen={openAgentConfig}
                />
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                {matter.tags.map((tag) => (
                  <MatterTagChip
                    key={tag}
                    tag={resolveMatterTag(tagsByName, tag)}
                    onRemove={() =>
                      setFields({ tags: matter.tags.filter((value) => value !== tag) })
                    }
                    removeLabel={t('matters.actions.removeTag', { tag })}
                  />
                ))}
                <MatterTagPicker
                  selectedTags={matter.tags}
                  tagDefinitions={tagItems}
                  onChange={(tags) => setFields({ tags })}
                  // 轮 3 #2 —— 设计的创建流带 StylePicker：名字进 matter.tags；选了非默认
                  // 样式才 upsert 定义行（`upsert_tag_style` 服务端就是 upsert，行不存在会建；
                  // 默认样式跳过写 = 与旧「加名字即隐式建标签」路径逐字节同）。样式写失败
                  // 不拦标签本身 —— 标签已在，样式仍可去管理器里补。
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
              </div>
            </div>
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
            {matterAgentEnabled ? (
              <HoverTip asChild text={t('matters.runs.runNowChatHint')}>
                <button
                  type="button"
                  onClick={startFollowUpChat}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--r-ctl)] border border-ink-border px-2.5 py-1.5 text-aux hover:bg-ink-3"
                >
                  <Sparkles size={13} /> {t('matters.runs.runNow')}
                </button>
              </HoverTip>
            ) : null}
            <OverflowMenu items={moreItems} label={t('matters.detail.more')} width={192} />
          </div>
        </header>

        {/* 设计 detail.jsx:641-657 —— 40px 高的下划线 tab 条（选中 = accent 前景 + 600 字重
            + 底部 2px accent 下划线），不是 SegmentedControl 的胶囊轨。设计本身没画滑块，
            下划线改共享 indicator 平移 + 按下轻缩，按 DESIGN.md §9.3 与本仓已有的
            role=tab 同类控件（`ui/segmented.tsx` 的 `.seg button`，同样是 tablist 里的
            测量式滑动 indicator + `active:scale-[0.96]`）推导（轮 5 dogfood 反馈②）。 */}
        <div
          ref={tabListRef}
          role="tablist"
          aria-label={t('matters.tabs.label')}
          onKeyDown={onTabKeyDown}
          className="relative flex h-10 shrink-0 items-center gap-0.5 border-b border-ink-border px-4"
        >
          <span
            ref={tabIndicatorRef}
            aria-hidden
            className="invisible absolute -bottom-px left-0 h-0.5 rounded-full bg-coral/100"
          />
          {detailTabs.map(({ value, count, dot, failed }) => {
            const TabIcon = MATTER_DETAIL_TAB_ICONS[value]
            const active = tab === value
            return (
              <button
                key={value}
                type="button"
                role="tab"
                id={`${tabsId}-${value}`}
                aria-selected={active}
                aria-controls={`${tabsId}-panel`}
                tabIndex={active ? 0 : -1}
                data-tab={value}
                onClick={() => selectTab(value)}
                className={cn(
                  'relative inline-flex h-full items-center gap-1.5 px-3 text-body transition-colors duration-fast ease-standard',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
                  'active:scale-[0.96]',
                  active ? 'font-semibold text-coral' : 'text-ink-fg-2 hover:text-ink-fg'
                )}
              >
                <TabIcon size={13} />
                {t(`matters.tabs.${value}`)}
                {count !== null ? (
                  <span className="font-mono text-micro tabular-nums text-ink-fg-3">{count}</span>
                ) : null}
                {dot ? (
                  <span
                    aria-label={t('matters.resource.suggested')}
                    className="size-1.5 rounded-full bg-ai"
                  />
                ) : null}
                {failed ? (
                  <span
                    role="img"
                    aria-label={t('matters.context.loadIncomplete')}
                    className="size-1.5 rounded-full bg-warn"
                  />
                ) : null}
              </button>
            )
          })}
        </div>

        <div
          ref={bodyScrollRef}
          className="min-h-0 flex-1 overflow-y-auto p-5 scrollbar-thin"
          onScroll={(e) => onBodyScroll(e.currentTarget.scrollTop)}
        >
          {/* 设计 detail.jsx:230-244 —— 归档 / 回收站的状态条，带就地出口。原先「恢复」与
              「取消归档」只藏在「更多」菜单里，翻到一个已删除的事项时正文毫无提示。 */}
          <MatterLifecycleBanner
            matter={matter}
            busy={transition.isPending}
            now={now}
            locale={i18n.language || 'zh-CN'}
            onRestore={() => transition.mutate(matter.deleted_at !== null ? 'restore' : 'reopen')}
          />
          {oldestUpdate ? (
            <div className="mb-5 flex items-center gap-3 rounded-[var(--r-card)] border border-ai/25 bg-ai/[0.06] p-4">
              <span className="grid size-8 place-items-center rounded-lg bg-ai/12 text-ai">
                <Sparkles size={16} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-body font-medium">
                  {t('matters.review.attention', { count: oldestUpdate.change_count })}
                  {updates.length > 1 ? (
                    <span className="font-normal text-ink-fg-2">
                      {' · '}
                      {t('matters.review.moreProposals', { count: updates.length - 1 })}
                    </span>
                  ) : null}
                </p>
                <p className="mt-1 text-meta text-ink-fg-2">
                  <HoverTip
                    portal
                    text={
                      oldestUpdate.agent_run_id == null
                        ? formatMatterDateTime(oldestUpdate.created_at, i18n.language)
                        : `${formatMatterDateTime(oldestUpdate.created_at, i18n.language)}\n${t('matters.review.run', { id: oldestUpdate.agent_run_id })}`
                    }
                  >
                    <span>
                      {formatMatterAgo(oldestUpdate.created_at, now, i18n.language || 'zh-CN')}
                    </span>
                  </HoverTip>
                </p>
              </div>
              <HoverTip text={t('matters.runs.review')} shortcut="mattersReview" side="left">
                <button
                  type="button"
                  disabled={reviewOpening}
                  onClick={reviewOldest}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-ai px-3 py-2 text-aux text-white disabled:opacity-60"
                >
                  {reviewOpening ? <Loader2 size={12} className="animate-spin" /> : null}
                  {t('matters.runs.review')}
                </button>
              </HoverTip>
            </div>
          ) : null}
          {updatesFailed ? (
            <QueryErrorState
              className="mb-5"
              title={t('matters.error.proposalsTitle')}
              error={updatesSource.error}
              retrying={updatesSource.isFetching}
              onRetry={() => void updatesSource.refetch()}
            />
          ) : null}
          <div className="mb-5">
            <AttnBand
              matter={matter}
              signals={detailAttention}
              hasProposal={updates.length > 0}
              onAction={onAttentionAction}
            />
          </div>
          {/* D7（0813 dogfood）—— tab 切换过渡。此前是硬替换：点一下整块内容当场换人，
              读起来像跳帧。用 `useEnterAnimation`（进场半条，退场没有意义 —— 旧 tab 的数据
              随 `tab` 一起消失，接退场要把四份数据全保活）+ `key={tab}` 保证每次切换都重新
              挂载、动效从头播。位移只有 4px、只动 transform/opacity，不碰高度（§1 红线）；
              reduced-motion 由 hook 内部短路。
              key 也带上当前显示的事项：详情不随事项重新挂载，只按 tab 区分时，编辑中的卡片
              会带着上一条事项的草稿留在新事项页上，点保存就写进新事项。用 matter.public_id
              而不是 matterId：占位期间显示的仍是上一条，新数据到了才换。 */}
          <div
            key={`${matter.public_id}:${tab}`}
            ref={tabPanelAnim}
            id={`${tabsId}-panel`}
            role="tabpanel"
            aria-labelledby={`${tabsId}-${tab}`}
          >
            {tab === 'state' ? (
              <div className="space-y-5">
                {/* 设计 detail.jsx:663-667 —— 「背景与目标」独立成卡、排在「当前状态」之前
                  （补充规格 §5.1）。这两张卡此前挤在同一张 StateCard 里，且顺序相反。 */}
                <GoalCard
                  matter={matter}
                  saving={saving('background', 'goal')}
                  goalCheckAdding={goalCheckAdds > 0}
                  onProseSave={savePatch}
                  onGoalChecksSave={addGoalCheck}
                  onGoalCheckToggle={(goal_checks) => setFields({ goal_checks })}
                  onGoalCheckDelete={(goal_checks) =>
                    setFields({ goal_checks }, (result) =>
                      pushUndoToast(t('matters.state.goalCheckDeleted'), result, matterId)
                    )
                  }
                  markingDone={saving('status')}
                  onMarkDone={matter.status === 'done' ? undefined : () => changeStatus('done')}
                />
                <StateCard
                  matter={matter}
                  saving={saving('current_summary')}
                  now={now}
                  locale={i18n.language || 'zh-CN'}
                  onSummarySave={(current_summary, onSaved) =>
                    savePatch({ current_summary }, onSaved)
                  }
                  // flag 关时只留新鲜度指示。
                  onRegenerate={matterAgentEnabled ? () => startFollowUpRun() : undefined}
                  regenerating={Boolean(activeRun) || startRun.isPending}
                />
                {/* 派发记录没读出来时不能当成「还没派发」：照常显示条目，但先说清楚。 */}
                {dispatchesQuery.isError && dispatchesQuery.data === undefined ? (
                  <QueryErrorState
                    title={t('matters.error.dispatchesTitle')}
                    error={dispatchesQuery.error}
                    retrying={dispatchesQuery.isFetching}
                    onRetry={() => void dispatchesQuery.refetch()}
                  />
                ) : null}
                <ItemGroups
                  items={items}
                  stakeholders={stakeholderItems}
                  resources={resourceItems}
                  now={now}
                  locale={i18n.language || 'zh-CN'}
                  matterId={matterId}
                  // 执行契约整块挂事项 Agent 闸：派发就是跑一轮 headless run，
                  // agent 关着的时候画一个派发入口 = 派出去永远不动。
                  dispatchEnabled={matterAgentEnabled}
                  dispatches={dispatchesQuery.data ?? EMPTY_DISPATCHES}
                  agentProfiles={profilesQuery.data ?? EMPTY_AGENT_PROFILES}
                  onSetItemProfile={(item, profile) => setItemProfile.mutate({ item, profile })}
                  onReviewUpdate={setReviewId}
                  busyItemIds={busyItemIds}
                  onToggle={toggleItem}
                  onAdd={(kind) => {
                    setAddKind(kind)
                    setAddOpen(true)
                  }}
                  onRename={(item, title) => renameItem.mutateAsync({ item, title })}
                  onDelete={(item) => removeItem.mutate(item)}
                  onOpenResource={setDrawerSnapshot}
                />
              </div>
            ) : tab === 'context' ? (
              <MatterContextTab
                matter={matter}
                items={items}
                resources={resourceItems}
                stakeholders={stakeholderItems}
                resourcesLoad={
                  resourcesFailed
                    ? {
                        error: resources.error,
                        retrying: resources.isFetching,
                        retry: () => void resources.refetch()
                      }
                    : null
                }
                stakeholdersLoad={
                  stakeholdersFailed
                    ? {
                        error: stakeholders.error,
                        retrying: stakeholders.isFetching,
                        retry: () => void stakeholders.refetch()
                      }
                    : null
                }
                onOpenResource={setDrawerSnapshot}
                onTogglePin={(item) => toggleResourcePin.mutate(item)}
                onChanged={() => void refresh()}
              />
            ) : tab === 'runs' && runsQuery.isError && runsQuery.data === undefined ? (
              <QueryErrorState
                title={t('matters.runs.loadFailed')}
                error={runsQuery.error}
                retrying={runsQuery.isFetching}
                onRetry={() => void runsQuery.refetch()}
              />
            ) : tab === 'runs' && runsQuery.isPending ? (
              <PickerLoading />
            ) : tab === 'runs' ? (
              <MatterRunsPane
                runs={runs}
                updates={updates}
                onReview={setReviewId}
                onCancel={(runId) => cancelRun.mutate(runId)}
              />
            ) : (
              <MatterProgressLane
                matterId={matterId}
                matterVersion={matter.version}
                entries={progress}
                events={timeline}
                locale={i18n.language || 'zh-CN'}
                composerOpen={progressComposerOpen}
                onComposerOpenChange={setProgressComposerOpen}
              />
            )}
          </div>
        </div>

        <AddItemModal
          key={`${addKind}-${addOpen ? 'open' : 'closed'}`}
          open={addOpen}
          initialKind={addKind}
          busy={addItem.isPending}
          onClose={() => setAddOpen(false)}
          onAdd={(input) => addItem.mutate(input)}
        />

        <MatterTagManagerModal
          open={tagManagerOpen}
          tags={tagItems}
          onOpenChange={setTagManagerOpen}
        />

        {renderDeleteDialog ? (
          <div
            ref={deleteDialogScopeRef}
            className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4"
            role="presentation"
            tabIndex={-1}
            onKeyDown={(event) => {
              if (isDialogEscape(event)) {
                event.stopPropagation()
                closeDelete()
                return
              }
              handleDeleteTab(event)
            }}
          >
            <div
              data-anim-card
              role="dialog"
              aria-modal="true"
              aria-labelledby="matter-delete-title"
              aria-describedby="matter-delete-hint"
              className="w-full max-w-md rounded-[var(--r-card)] border border-fail/30 bg-ink-1 p-5 shadow-md"
            >
              <h2 id="matter-delete-title" className="text-lead font-semibold text-fail">
                {t('matters.delete.title')}
              </h2>
              <p id="matter-delete-hint" className="mt-2 text-body text-ink-fg-1">
                {t('matters.delete.hint', { id: matter.public_id })}
              </p>
              <input
                data-autofocus
                value={deleteConfirmation}
                onChange={(event) => setDeleteConfirmation(event.target.value)}
                readOnly={permanentDelete.isPending}
                onKeyDown={(event) => {
                  if (
                    isEnterKey(event) &&
                    !event.repeat &&
                    canDelete &&
                    !permanentDelete.isPending
                  ) {
                    permanentDelete.mutate()
                  }
                }}
                aria-labelledby="matter-delete-title"
                aria-describedby="matter-delete-hint"
                className="mt-4 w-full rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-3 py-2 font-mono text-body"
              />
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={closeDelete}
                  className="rounded-[var(--r-ctl)] px-3 py-2 text-body hover:bg-ink-3"
                >
                  {t('common.cancel')}
                </button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={!canDelete}
                  pending={permanentDelete.isPending}
                  onClick={() => permanentDelete.mutate()}
                  className="disabled:opacity-50"
                >
                  {t('matters.actions.permanentDelete')}
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </article>
      {/* 右侧上下文抽屉已移除（0812 dogfood D-D：与「上下文」tab 重复，且它 ≥1400px 才
          渲染，把跟进配置藏在窗口宽度后面）。它独有的三样东西各自迁走：绑定卡 →
          MatterAgentConfigModal；资料置顶钮 / 置顶分区 / 按 kind 取图标 → MatterContextTab。 */}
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
          onReview={setReviewId}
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
