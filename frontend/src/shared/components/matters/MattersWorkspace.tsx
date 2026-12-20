import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Archive, Copy, FilterX, RotateCcw, SlidersHorizontal, Tags, Trash2 } from 'lucide-react'

import { MATTER_STATUSES } from '@shared/api/types/matter'
import type { Matter, MatterCreateInput, MatterListResponse } from '@shared/api/types/matter'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import type { PopmenuItem } from '@shared/components/ui/Popmenu'
import { pickNeighbor } from '@shared/hooks/useListContinuity'
import { useMediaQuery } from '@shared/hooks/useMediaQuery'
import { cn } from '@shared/lib/cn'
import { UNDO_WINDOW_MS } from '@shared/lib/deferredCommit'
import { describeError } from '@shared/lib/describeError'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { deriveFocusStats } from '@shared/lib/matterDerive'
import { useDomainCollapsed, useDomainWidth, useNavShell } from '@shared/state/nav-shell'
import { selectActiveTargetId, useTabWorkspace } from '@shared/state/tab-workspace'
import { closeObjectTab } from '@shared/state/tab-workspace-bridge'
import { toastError, toastSuccess, useToastStore } from '@shared/state/toast'

import { MatterCreateDialog } from './MatterCreateDialog'
import { MatterDetail } from './MatterDetail'
import { MatterFocus } from './MatterFocus'
import { MatterList } from './MatterList'
import {
  MatterBoardSkeleton,
  MatterDetailSkeleton,
  MattersWorkspaceSkeleton
} from './MatterSkeleton'
import { MatterTagManagerModal } from './MatterTagManagerModal'
import { MatterViewNav } from './MatterViewNav'
import { useAttentionAction, useMatterFlags, useMattersApi } from './hooks'
import { matterDetailQueryOptions } from './matterDetailQuery'
import { refreshMatter } from './matterMutation'
import { matterNumericId, registerMatterIdentity } from './matterTabIdentity'
import { readLastSelectedMatterId } from './matterLastSelected'
import { useMatterWorkspace } from './matterWorkspaceStore'
import { toastMatterFailure } from './matterWriteErrorText'
import {
  activeMatterFilterCount,
  applyMatterListQuery,
  DEFAULT_MATTER_LIST_QUERY,
  groupMatters,
  matterInScope,
  MATTER_QUICK_FILTER_ICONS,
  MATTER_QUICK_FILTERS,
  MATTER_SCOPE_ICONS,
  MATTER_TAB_ICONS,
  orderedMatterIds
} from './matterListQuery'
import type { MatterRevealTarget, MatterScope } from './matterListQuery'
import { useMatterNavigation } from './navigation'
import { focusWhenVisible } from './focusWhenVisible'
import {
  useMatterLifecycle,
  useMatterStatusWrite,
  type MatterLifecycleReturnCause
} from './useMatterLifecycle'
import { useMatterListRows } from './useMatterListRows'
import { useMatterUndoToast } from './useMatterUndoToast'
import { MATTER_STATUS_ICONS } from './matterVocab'
import { adjacentMatterId, moveBoardSignalFocus, useMatterShortcuts } from './useMatterShortcuts'

// V3-10 —— 「让位给详情」的断点按设计 H3§1 定 880（原 1180）。镜像下方 grid 的
// `max-[880px]:grid-cols-1` 断点（清单/详情单列折叠 = 同一时刻只露一个面）。用它判定
// 「清单与详情是否并排可见」，不是猜一个新数字：数字漂了两处会各说各话。
const WORKSPACE_STACKED_QUERY = '(max-width: 880px)'

export function MattersWorkspace(): React.ReactElement | null {
  const { t } = useTranslation()
  const api = useMattersApi()
  const {
    mattersEnabled: enabled,
    matterAgentEnabled,
    flagsPending,
    flagsError,
    refetchFlags
  } = useMatterFlags()
  const queryClient = useQueryClient()
  // V3-01 —— 左侧 176px 视图列删除，12 档 view 收敛成「事项 / 今日看板」两个视图 + 查询模型
  // （matterListQuery.ts）。默认落今日看板（≙ 旧默认 view 'focus'）；有有效的「记住上次选中」
  // 记录时 V3-11 的冷启动 effect（见下方 `initialSelectionApplied`）会把它改成 'list'。
  // 08-27 波 2 —— 两个视图的切换入口在二级栏顶部的折叠组（MatterViewNav），不再是通栏 tab 栏。
  //
  // task 08-20 P0-3 —— 这一组（tab / query / search / selectedId / 折叠组 / 冷启动标记）住在
  // **模块级 store**（matterWorkspaceStore.ts）：本组件随路由切换整树卸载，放 useState 就是
  // 「每次进事项页都先渲染一帧看板、等 `/matters` 回来再翻到清单」的抖动本体，搜索词与筛选
  // 也一并丢。视觉/几何类的本地状态（拖拽宽度）仍留在组件里 —— 它们没有跨进入的
  // 连续性诉求。
  const tab = useMatterWorkspace((state) => state.tab)
  const setTab = useMatterWorkspace((state) => state.setTab)
  const query = useMatterWorkspace((state) => state.query)
  const setQuery = useMatterWorkspace((state) => state.setQuery)
  const selectedId = useMatterWorkspace((state) => state.selectedId)
  const search = useMatterWorkspace((state) => state.search)
  const setSearch = useMatterWorkspace((state) => state.setSearch)
  const selectMatter = useMatterWorkspace((state) => state.selectMatter)
  const revealMatter = useMatterWorkspace((state) => state.revealMatter)
  const jumpToQuickFilter = useMatterWorkspace((state) => state.applyQuickFilter)
  // V3-11 —— 冷启动的「记住上次选中 / 选第一条」只做一次：数据首次就绪后跑一遍下方 effect
  // 就把这个翻 true，之后 `visible`/`liveMatters` 再怎么变都不再重新挑选（否则用户手动选了
  // 别的事项后，任何一次列表刷新都会把选中悄悄冲回「第一条」）。住在 store 里 ⇒ 切走再回也
  // 不会重挑一次（那正是「回来时选中被冲掉」的老毛病）。
  const initialSelectionApplied = useMatterWorkspace((state) => state.initialSelectionApplied)
  const markInitialSelectionApplied = useMatterWorkspace(
    (state) => state.markInitialSelectionApplied
  )
  const revealedId = useMatterWorkspace((state) => state.revealedId)
  const clearRevealed = useMatterWorkspace((state) => state.clearRevealed)
  const clearFiltersKeepingSelection = useMatterWorkspace(
    (state) => state.clearFiltersKeepingSelection
  )
  const restoreView = useMatterWorkspace((state) => state.restoreView)
  const openCreate = useMatterWorkspace((state) => state.openCreate)
  const createDefaults = useMatterWorkspace((state) => state.createDefaults)
  const dialog = useMatterWorkspace((state) => state.dialog)
  const setDialog = useMatterWorkspace((state) => state.setDialog)
  // 进来之前（侧栏速览）请求打开的弹窗照常打开；离开时收起，否则下次进来会凭空弹出一张空表单。
  // 挂载时写回一次：StrictMode 会先空跑一遍清理，不写回请求就丢了。
  const [requestedDialog] = useState(dialog)
  useEffect(() => {
    setDialog(requestedDialog)
    return () => setDialog(null)
  }, [requestedDialog, setDialog])
  const [reviewTarget, setReviewTarget] = useState<{ matterId: string; updateId: number } | null>(
    null
  )
  const navigationTarget = useMatterNavigation((state) => state.targetPublicId)
  const clearNavigationTarget = useMatterNavigation((state) => state.clear)
  // E10③—— 清单与详情并排可见（>880px）时详情页的上/下切换钮不再需要：用户可以直接点清单里
  // 的另一行。只在窄屏折叠成单列、详情独占视口时才露出（design detail.jsx:174 `narrow &&
  // <PrevNext.../>` 同一判据）。
  const stackedLayout = useMediaQuery(WORKSPACE_STACKED_QUERY)
  // 清单列 = 事项域的「二级栏」（registry second:'page'）：折叠态与记忆宽读 nav-shell store
  // （09-01 侧栏批，按域一份）。窄窗单列（≤880）由下面的 max-[880px] 断点自治，不受折叠影响。
  const listCollapsed = useDomainCollapsed('matters')
  const listWidth = useDomainWidth('matters')

  const {
    now,
    liveMatters,
    livePending,
    liveLoaded,
    liveFailed,
    onlyArchived,
    retryArchived,
    livePartial,
    retryLive,
    scopeRows,
    scopePending,
    scopeLoaded,
    visible,
    searchPending,
    loading,
    onRetry,
    onRetrySearch,
    partial,
    scopeTotal,
    queryContext,
    attentionItems,
    attentionIndex,
    onRetryAttention,
    updateIndex,
    reviewUnavailable,
    attentionPending,
    reviewPending,
    tags: tagDefinitions
  } = useMatterListRows({ enabled, agentEnabled: matterAgentEnabled })
  // V3-05 —— 详情页上/下条导航按**分组后的视觉顺序**走：分组会重排行的先后（标签维度还会让
  // 同一行出现在多个组里），仍按扁平序导航的话「下一条」会跳到屏幕上别处。两处都过
  // `groupMatters` 这一个函数，序不可能劈叉；`orderedMatterIds` 顺带把标签维度的重复 id 去掉
  // （MatterDetail 用 indexOf 定位当前条，重复 id 会让计数虚高、翻页原地打转）。
  const visibleIds = useMemo(
    () => orderedMatterIds(groupMatters(visible, query.group, now)),
    [now, query.group, visible]
  )

  // 归档、移入回收站之后要选相邻的一条，或从一条已被筛掉的事项按 J / K 往下走时，那一行可能
  // 已经不在清单里了，所以记住它最后一次在场时的顺序。
  const visibleIdsRef = useRef(visibleIds)
  const lastSeenIdsRef = useRef(visibleIds)
  useEffect(() => {
    visibleIdsRef.current = visibleIds
    if (selectedId !== null && visibleIds.includes(selectedId)) lastSeenIdsRef.current = visibleIds
  }, [selectedId, visibleIds])
  const queryContextRef = useRef(queryContext)
  useEffect(() => {
    queryContextRef.current = queryContext
  }, [queryContext])

  // 看板 tab 的角标与看板 tile 同一单位：需关注的事项数 + 有待审阅提案的事项数（只算活跃事项）。
  const boardStats = useMemo(
    () => deriveFocusStats(liveMatters, attentionItems, updateIndex, now),
    [attentionItems, liveMatters, now, updateIndex]
  )

  // 行点击的回调要引用稳定：它进 MatterList 的 `rowProps`，每次 render 换一个新函数会让
  // react-window 把可见行全部重渲一遍（虚拟化省下来的那点开销正好还回去）。
  const handleSelectMatter = useCallback(
    // 点行 = 开标签（去重激活在 store），标题随行数据带上（免得新标签空标题等详情回填）。
    // 🔴 顺带切到清单视图：08-27 波 2 起清单列在看板视图下也在场，不切的话点了行主区还是
    // 看板 —— 看着像「点了没反应」。store 的标签订阅腿在这条路径上帮不上忙（它的判据是
    // 「投影值与当前选中不同」，而这里已经先把选中设好了）。
    (matter: Matter): void => {
      // 链接指向的事项还在取时用户点了别的行：以这次点击为准，别等取回来再把它顶掉。
      markInitialSelectionApplied()
      clearNavigationTarget()
      selectMatter(matter.public_id, { title: matter.title })
      setTab('list')
    },
    [clearNavigationTarget, markInitialSelectionApplied, selectMatter, setTab]
  )

  const attentionAction = useAttentionAction()

  const handleAttentionAction = (
    matterId: string,
    signalId: number,
    action: 'resolved' | 'snoozed' | 'dismissed'
  ): void => {
    attentionAction.mutate({ matterId, signalId, action })
  }

  // 打开一件被筛选或搜索挡住的事项时，替用户放宽了条件：说清改了什么，并能换回去。
  const showMatter = useCallback(
    (matter: MatterRevealTarget): void => {
      const before = revealMatter(matter, queryContextRef.current)
      if (!before) return
      useToastStore.getState().push({
        variant: 'info',
        title: t('matters.list.filtersRelaxed', { title: matter.title }),
        ttlMs: UNDO_WINDOW_MS,
        // 普通动作，不进 ⌘Z：换回筛选不是撤销刚才那一步写入。
        action: { label: t('matters.list.restoreFilters'), onClick: () => restoreView(before) }
      })
    },
    [restoreView, revealMatter, t]
  )

  // 「展示某个具体事项」（看板卡片 / 深链 / 新建落点）与「看板 tile 跳转」都是 store 里的
  // 组合 action（`revealMatter` / `applyQuickFilter`，见 matterWorkspaceStore.ts）：它们要
  // 一次改动 tab + 筛选 + 选中三项，拆成三次 setState 会多渲染两帧中间态。

  // V3-11 —— 冷启动「记住上次选中 / 选第一条」（设计 H3§1），只跑一次（见
  // `initialSelectionApplied` 声明处的理由）。
  //
  // 深链跳转（下面的 `navigationTarget` effect）优先级更高：有目标时这里直接让路。目标打开成功
  // 由那边标记「已处理」；打不开（事项已删除）则清掉目标，这里照常做一次初选。
  //
  // 恢复的判据只认「当前 scope（冷启动 = 默认 open）的可见集」，直接用
  // `DEFAULT_MATTER_LIST_QUERY` 现算一遍（不读 `visible`/`query` 这两个可能已被用户改动的
  // 活变量）——owner 拍板：不为了凑一个恢复结果去偷偷切用户的 scope/筛选；存的那条如果已被
  // 归档/删除/推进到 done，就在这份候选集里缺席，自然退化成「无记录 → 选第一条」。
  //
  // 🔴 task 08-20：这一条用 `useLayoutEffect`。状态提升已经消掉了「每次进入都翻一遍」，剩下
  // 每个应用会话的**第一次**：数据落地那一帧 tab 还是 'board'，普通 effect 会让真看板先被画
  // 出来一帧再翻到清单。layout effect 在浏览器绘制前跑完，那一帧不会上屏。
  useLayoutEffect(() => {
    if (initialSelectionApplied || !liveLoaded || navigationTarget) return
    markInitialSelectionApplied()
    // 首次进来之前已经在侧栏速览或标签条上点开了一件（可能已归档、或排在没加载的页）：就用它。
    if (useMatterWorkspace.getState().selectedId !== null) return
    // 08-27 标签工作区：先注册身份索引（本 layout effect 跑在上面的注册 effect **之前**，
    // 不内联注册的话冷启动初选的标签转发会因索引未命中而落空）。
    for (const matter of liveMatters) registerMatterIdentity(matter.id, matter.public_id)
    // ⓪ 恢复的激活事项标签优先（PRD：冷启动初选不得覆盖恢复的激活标签）。标签指向的
    // 事项不在活跃集（已归档/已删）时退化走原有三路分叉。
    const restoredTarget = selectActiveTargetId(useTabWorkspace.getState(), 'matter')
    if (restoredTarget !== null) {
      const restored = liveMatters.find((matter) => matter.id === restoredTarget)
      if (restored) {
        selectMatter(restored.public_id, { title: restored.title })
        setTab('list')
        return
      }
    }
    const candidates = applyMatterListQuery(
      liveMatters,
      DEFAULT_MATTER_LIST_QUERY,
      '',
      queryContext
    )
    const stored = readLastSelectedMatterId()
    if (stored && candidates.some((matter) => matter.public_id === stored)) {
      // 冷启动初选走 replace：激活位已有事项标签就原位换目标，没有就退化成 openTab。
      selectMatter(stored, { mode: 'replace' })
      setTab('list')
    } else if (candidates.length > 0) {
      selectMatter(candidates[0].public_id, {
        mode: 'replace',
        title: candidates[0].title
      })
    }
  }, [
    initialSelectionApplied,
    liveLoaded,
    liveMatters,
    markInitialSelectionApplied,
    navigationTarget,
    queryContext,
    selectMatter,
    setTab
  ])

  // 换了范围（已归档、回收站……）且选中项不在新范围里时收起详情。筛选、搜索、别的事项更新把它
  // 挤出已加载的页都不算，详情留着。范围数据还没到、搜索结果还没到时先不判。`revealedId` 是刚
  // 打开、清单可能还没加载到的那条，不受此限。
  const judgedScopeRef = useRef(query.scope)
  const selectedRow = useMemo(
    () => scopeRows.find((matter) => matter.public_id === selectedId),
    [scopeRows, selectedId]
  )
  const selectedVisible = useMemo(
    () => visible.some((matter) => matter.public_id === selectedId),
    [selectedId, visible]
  )
  useEffect(() => {
    if (!selectedId) {
      judgedScopeRef.current = query.scope
      return
    }
    if (!scopeLoaded || searchPending) return
    const scopeChanged = judgedScopeRef.current !== query.scope
    judgedScopeRef.current = query.scope
    if (revealedId === selectedId) {
      if (selectedVisible && selectedRow) clearRevealed()
      return
    }
    const inScope = selectedVisible || (selectedRow && matterInScope(selectedRow, query.scope))
    if (scopeChanged && !inScope) selectMatter(null)
  }, [
    clearRevealed,
    query.scope,
    revealedId,
    scopeLoaded,
    searchPending,
    selectMatter,
    selectedId,
    selectedRow,
    selectedVisible
  ])

  // 正在看的事项不在清单里时说明原因。没有筛选、它也确实在当前范围里，就只是还没加载到，不提示。
  // 它不在已加载的行里时，归属从详情缓存里看（详情区负责取，这里只读）。
  const { data: selectedDetail } = useQuery({
    ...matterDetailQueryOptions(api, selectedId ?? ''),
    enabled: false
  })
  const selectedMatter = selectedRow ?? selectedDetail?.matter
  const selectionHidden =
    tab === 'list' &&
    selectedId !== null &&
    scopeLoaded &&
    !searchPending &&
    !selectedVisible &&
    (activeMatterFilterCount(query) > 0 ||
      search.trim() !== '' ||
      (selectedMatter !== undefined && !matterInScope(selectedMatter, query.scope)))
  // 同链接打开：只放宽挡住它的那几项，提示里可以换回原来的筛选。
  const showSelectedInList = (): void => {
    if (selectedMatter) showMatter(selectedMatter)
    else clearFiltersKeepingSelection(query.scope)
  }

  const closeRemoved = (matterId: string): void => {
    // 先清本地选中（后继标签接管时会重设），再收掉它的标签 —— 反过来的话 closeTab 的后继
    // 同步刚设好的选中会被 null 冲掉。
    const numericId = matterNumericId(matterId)
    selectMatter(null)
    if (numericId !== null) closeObjectTab('matter', numericId)
  }
  const mountedRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  // 离开后选中落到的那一条：相邻的一条，或关掉标签后接管的事项标签，都没有时是 null。
  const advancedToRef = useRef(new Map<string, string | null>())
  // 归档或移入回收站之后接着看相邻的一条；一条都不剩才收起详情和它的标签。返回选中动没动。
  const handleLifecycleLeave = (matterId: string): boolean => {
    // 人可能已经离开事项页：这时换选会激活事项标签，把他拽回来。
    if (!mountedRef.current || useMatterWorkspace.getState().selectedId !== matterId) return false
    const neighbor = pickNeighbor(lastSeenIdsRef.current, visibleIdsRef.current, matterId)
    if (neighbor) selectMatter(neighbor, { mode: 'replace' })
    else closeRemoved(matterId)
    advancedToRef.current.set(matterId, useMatterWorkspace.getState().selectedId)
    return true
  }
  const handleLifecycleUndone = (matterId: string, cause: MatterLifecycleReturnCause): void => {
    const advancedTo = advancedToRef.current.get(matterId)
    advancedToRef.current.delete(matterId)
    // 提示还在、人已经离开事项页：数据照样恢复，但不把他拽回来。
    if (!mountedRef.current) return
    // 写入失败时人已经点到别的事项：只提示失败，不动选中。
    if (cause === 'failed' && useMatterWorkspace.getState().selectedId !== advancedTo) return
    selectMatter(matterId)
    setTab('list')
  }

  // 清单行的右键菜单：改状态、归档 / 移入废纸篓（与详情同一条写入）、复制编号。
  const pushUndoToast = useMatterUndoToast()
  const rowLifecycle = useMatterLifecycle({
    onLeave: handleLifecycleLeave,
    onReturn: handleLifecycleUndone,
    pushUndoToast
  })
  const writeStatus = useMatterStatusWrite()
  const rowMenuItems = (matter: Matter): PopmenuItem[] => {
    const trashed = matter.deleted_at !== null
    const archived = matter.archived_at !== null
    // ⇧E / ⌘⌫ 作用于正在看的事项，只在那一行上标出，免得按提示按键处理了另一件。
    const viewing = matter.public_id === selectedId
    return [
      ...(trashed
        ? []
        : [
            {
              kind: 'submenu',
              id: 'status',
              label: t('matters.list.rowMenuStatus'),
              hint: t(`matters.status.${matter.status}`),
              items: MATTER_STATUSES.map((status): PopmenuItem => {
                const Icon = MATTER_STATUS_ICONS[status]
                return {
                  kind: 'radio',
                  id: `status-${status}`,
                  label: t(`matters.status.${status}`),
                  icon: <Icon size={13} />,
                  checked: matter.status === status,
                  closeOnSelect: true,
                  onSelect: () => {
                    if (status !== matter.status) writeStatus(matter, status)
                  }
                }
              })
            } satisfies PopmenuItem,
            archived
              ? ({
                  kind: 'action',
                  id: 'reopen',
                  icon: <RotateCcw size={13} />,
                  label: t('matters.actions.restoreArchive'),
                  onSelect: () => rowLifecycle.run(matter, 'reopen')
                } satisfies PopmenuItem)
              : ({
                  kind: 'action',
                  id: 'archive',
                  icon: <Archive size={13} />,
                  label: t('matters.actions.archive'),
                  shortcut: viewing ? shortcutDisplay('mattersArchive') : undefined,
                  onSelect: () => rowLifecycle.run(matter, 'archive')
                } satisfies PopmenuItem)
          ]),
      trashed
        ? {
            kind: 'action',
            id: 'restore',
            icon: <RotateCcw size={13} />,
            label: t('matters.actions.restore'),
            onSelect: () => rowLifecycle.run(matter, 'restore')
          }
        : {
            kind: 'action',
            id: 'trash',
            icon: <Trash2 size={13} />,
            label: t('matters.actions.trash'),
            shortcut: viewing ? shortcutDisplay('mattersTrash') : undefined,
            tone: 'danger',
            onSelect: () => rowLifecycle.run(matter, 'trash')
          },
      { kind: 'separator', id: 'sep-copy' },
      {
        kind: 'action',
        id: 'copy-id',
        icon: <Copy size={13} />,
        label: t('matters.list.copyId'),
        hint: matter.public_id,
        onSelect: () => {
          void navigator.clipboard.writeText(matter.public_id).then(
            () => toastSuccess(t('matters.list.copiedId', { id: matter.public_id })),
            () => toastError(t('matters.list.copyIdFailed'))
          )
        }
      }
    ]
  }

  const showScope = (scope: MatterScope): void => {
    setQuery({ ...useMatterWorkspace.getState().query, scope })
    setTab('list')
  }
  const clearAllFilters = (): void => {
    setQuery({
      ...useMatterWorkspace.getState().query,
      quick: [],
      statusGroups: [],
      priorities: [],
      tags: []
    })
    setTab('list')
  }
  // 筛选菜单在清单列里：单列布局先让清单露出来，宽屏先展开收起的清单列。
  const revealListColumn = (): void => {
    if (stackedLayout) {
      setTab('list')
      selectMatter(null)
    } else {
      useNavShell.getState().setCollapsed('matters', false)
    }
  }
  useRegisterPaletteCommands(
    'matters',
    [
      {
        id: 'showBoard',
        label: t('palette.commands.mattersShowBoard'),
        keywords: ['today board', '今日看板'],
        icon: MATTER_TAB_ICONS.board,
        enabled: tab !== 'board',
        run: () => setTab('board')
      },
      {
        id: 'showList',
        label: t('palette.commands.mattersShowList'),
        keywords: ['matter list', '事项清单'],
        icon: MATTER_TAB_ICONS.list,
        enabled: tab !== 'list',
        run: () => setTab('list')
      },
      {
        id: 'viewArchived',
        label: t('palette.commands.mattersViewArchived'),
        keywords: ['archived', '已归档'],
        icon: MATTER_SCOPE_ICONS.archived,
        run: () => showScope('archived')
      },
      {
        id: 'viewTrash',
        label: t('palette.commands.mattersViewTrash'),
        keywords: ['trash deleted', '废纸篓 删除'],
        icon: MATTER_SCOPE_ICONS.trash,
        run: () => showScope('trash')
      },
      {
        id: 'manageTags',
        label: t('palette.commands.mattersManageTags'),
        keywords: ['tags labels', '标签'],
        icon: Tags,
        run: () => setDialog('tags')
      },
      ...MATTER_QUICK_FILTERS.map((quick) => ({
        id: `quick-${quick}`,
        label: t('palette.commands.mattersQuickFilter', { name: t(`matters.quick.${quick}`) }),
        keywords: ['filter', '筛选'],
        icon: MATTER_QUICK_FILTER_ICONS[quick],
        run: () => jumpToQuickFilter(quick)
      })),
      {
        id: 'clearFilters',
        label: t('palette.commands.mattersClearFilters'),
        keywords: ['clear filters reset', '清除 筛选 重置'],
        icon: FilterX,
        enabled: activeMatterFilterCount(query) > 0,
        run: clearAllFilters
      },
      ...(['open', 'done', 'all'] as const).map((scope) => ({
        id: `scope-${scope}`,
        label: t('palette.commands.mattersScope', { name: t(`matters.scope.${scope}`) }),
        keywords: ['scope', '范围'],
        icon: MATTER_SCOPE_ICONS[scope],
        enabled: tab !== 'list' || query.scope !== scope,
        run: () => showScope(scope)
      })),
      {
        id: 'openFilterMenu',
        label: t('palette.commands.mattersOpenFilterMenu'),
        keywords: ['filter sort group menu', '筛选 排序 分组 菜单'],
        icon: SlidersHorizontal,
        run: () => {
          revealListColumn()
          // 清单列刚展开或刚露出来时，等它挂好再打开菜单。
          requestAnimationFrame(() => useMatterWorkspace.getState().requestFilterMenu())
        }
      }
    ],
    { title: t('palette.context.matters'), level: 'page', enabled }
  )

  const searchInputRef = useRef<HTMLInputElement>(null)
  useMatterShortcuts({
    enabled,
    onNavigate: (offset) => {
      if (tab === 'board' && moveBoardSignalFocus(offset)) return
      const next = adjacentMatterId(visibleIds, selectedId, offset, lastSeenIdsRef.current)
      if (next === null) return
      markInitialSelectionApplied()
      clearNavigationTarget()
      selectMatter(next, { mode: 'replace' })
      setTab('list')
    },
    onCreate: () => openCreate({ withContext: true }),
    onSearch: () => {
      // 单列布局里详情和清单只露一个，搜索框在清单那一面。
      revealListColumn()
      focusWhenVisible(() => searchInputRef.current)
    }
  })

  // 深链跳转（`useMatterNavigation`）：一次性目标，成功或失败后都清掉。目标不在已加载的活跃
  // 清单里（已归档、在回收站、排在后面的页）时按 id 单独取，再切到它所在的范围。
  useEffect(() => {
    if (!enabled || !navigationTarget || livePending) return
    const open = (matter: Matter): void => {
      registerMatterIdentity(matter.id, matter.public_id)
      markInitialSelectionApplied()
      showMatter(matter)
      // 「今天」页牌面的「去事项页逐项看」：事项打开后接着打开这份提案的审阅弹窗
      const { reviewUpdateId } = useMatterNavigation.getState()
      if (reviewUpdateId !== null) {
        setReviewTarget({ matterId: matter.public_id, updateId: reviewUpdateId })
      }
      clearNavigationTarget()
    }
    const loaded = liveMatters.find((matter) => matter.public_id === navigationTarget)
    if (loaded) {
      open(loaded)
      return
    }
    let stale = false
    queryClient.fetchQuery(matterDetailQueryOptions(api, navigationTarget)).then(
      (result) => {
        if (!stale) open(result.matter)
      },
      (error: unknown) => {
        if (stale) return
        clearNavigationTarget()
        if (describeError(error, t).kind === 'notFound') {
          toastError(t('matters.toast.notFound'), t('matters.toast.notFoundDetail'))
        } else {
          toastFailure({ title: t('matters.toast.openFailed'), error, t })
        }
      }
    )
    return () => {
      stale = true
    }
  }, [
    api,
    clearNavigationTarget,
    enabled,
    liveMatters,
    livePending,
    markInitialSelectionApplied,
    navigationTarget,
    queryClient,
    showMatter,
    t
  ])

  const create = useMutation({
    mutationFn: ({ input }: { input: MatterCreateInput; clearDraft: () => Promise<void> }) =>
      api.create(input),
    onSuccess: async (result, { clearDraft }) => {
      await clearDraft()
      setDialog(null)
      const matter = result.matter
      // 先把新事项放进清单第一页再跳过去，清单逐页重拉在后台校正，不让人对着旧清单干等。
      if (matter) {
        queryClient.setQueryData<InfiniteData<MatterListResponse>>(qk.matters.list(), (current) =>
          current && current.pages.length > 0
            ? {
                ...current,
                pages: current.pages.map((page, index) =>
                  index === 0
                    ? {
                        ...page,
                        items: [
                          matter,
                          ...page.items.filter((item) => item.public_id !== matter.public_id)
                        ]
                      }
                    : page
                )
              }
            : current
        )
      }
      void refreshMatter(queryClient, matter?.public_id ?? null)
      const before = matter ? revealMatter(matter, queryContextRef.current) : null
      // G-33 —— 设计 §2.23：创建后的这一句同时是「其余可以随后补齐」的教学位。
      // 🔴 不带撤销：后端确实给了「移入废纸篓」的 undo descriptor，但这里刚刚把用户**导航到
      // 了新建的事项详情**，撤销等于当场把他正看着的东西删掉；设计那张表也没给创建配撤销。
      if (!result.matter || !before) {
        toastSuccess(t('matters.toast.created'))
        return
      }
      useToastStore.getState().push({
        variant: 'success',
        title: t('matters.toast.created'),
        detail: t('matters.list.filtersRelaxed', { title: result.matter.title }),
        ttlMs: UNDO_WINDOW_MS,
        action: { label: t('matters.list.restoreFilters'), onClick: () => restoreView(before) }
      })
    },
    onError: (error) => toastMatterFailure(t('matters.toast.createFailed'), error, t)
  })

  // task 08-20 P0-3 —— 总闸**未知**（`/chat/config` 还在飞）时出整页骨架，而不是白屏：
  // 事项页的 chunk 有 591KB，加上这一次请求，`return null` 那段白屏肉眼可见。
  // 🔴 确定「事项已禁用」时仍然 null —— 骨架的意思是「马上就有内容」，对一个关掉的模块永远
  // 等不到，那是欺骗（也是为什么判据取 `flagsPending` 而不是 `!enabled`）。
  if (!enabled) {
    if (flagsPending) return <MattersWorkspaceSkeleton tab={tab} />
    // 总闸请求失败 ≠ 确定关着：不知道开没开时给出原因和重试，而不是整页白屏。
    if (flagsError)
      return (
        <QueryErrorState
          fill
          title={t('matters.error.flagsTitle')}
          hint={t('matters.error.flagsHint')}
          onRetry={refetchFlags}
        />
      )
    return null
  }

  // 链接指向的事项正在单独取。
  const resolvingTarget =
    navigationTarget !== null &&
    !liveMatters.some((matter) => matter.public_id === navigationTarget)
  const DetailEmptyIcon = MATTER_TAB_ICONS.list

  // 08-27 波 2 —— 单列折叠（≤880）下谁让位：主区有内容（看板 / 选中的事项）时露主区，
  // 否则露清单列。原判据只有选中项，那是「看板是通栏」时代的形状。
  const contentPaneVisible = tab === 'board' || resolvingTarget || selectedId !== null

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        // V3-10 —— 单列折叠断点按设计定 880；清单列宽读 `--app-second-w`（09-01 侧栏批：
        // 事项域自己的记忆，默认 336、可拖 280–420、折叠 0；过渡在 :root 的变量上）。
        // 08-27 波 2 —— 看板视图也走这套 grid：清单列是事项域的二级栏，不随视图消失
        // （原来 tab='board' 是通栏，左列边界会当场塌回 56）。
        className="grid min-h-0 flex-1 max-[880px]:grid-cols-1 grid-cols-[var(--app-second-w,336px)_minmax(420px,1fr)]"
      >
        <div
          className={cn(
            // 🔴 列容器不铺底色：菜单与清单各自铺 `bg-ink-1/55`（MatterList 的 section 自带
            // 一层），这里再铺一层同色会在清单区叠成两层、与菜单区分出一道色差。
            // 外壳 .nav-second-col：宽读变量、overflow 裁切、折叠态 visibility 延翻；窄窗单列占满。
            'nav-second-col flex-col border-r border-ink-border',
            contentPaneVisible && 'max-[880px]:hidden'
          )}
          data-nav-second
          data-collapsed={!stackedLayout && listCollapsed ? 'true' : 'false'}
          // 窄窗单列占满：authored .nav-second-col 在 utilities 之后，`max-[880px]:w-full` 压不过它，
          // 用内联写死（内联恒赢）。
          style={stackedLayout ? { width: '100%' } : undefined}
        >
          <div
            // 内层按记忆值定宽：过渡期间虚拟列表不重排（同 .nav-panel-inner 手法）。
            className="nav-second-col-inner flex-1 flex-col"
            style={{ width: stackedLayout ? '100%' : listWidth }}
          >
            <MatterViewNav
              tab={tab}
              boardAttention={boardStats.attentionMatterCount}
              boardReview={boardStats.reviewMatterCount}
              onSelectTab={setTab}
              onCreate={() => openCreate({ withContext: true })}
            />
            <div className="min-h-0 flex-1">
              <MatterList
                matters={visible}
                query={query}
                onQueryChange={setQuery}
                scopeTotal={scopeTotal}
                tags={tagDefinitions}
                // V3-05 —— 清单的分组与工作台的筛选/排序/导航序必须同一个「此刻」：
                // MatterList 随路由切换卸载重挂，自持一份的话跨零点会与 visibleIds 劈叉。
                now={now}
                selectedId={selectedId}
                attention={attentionIndex}
                updates={updateIndex}
                search={search}
                loading={loading}
                onRetry={onRetry}
                onRetrySearch={onRetrySearch}
                partial={partial}
                onSearchChange={setSearch}
                searchInputRef={searchInputRef}
                onShowSelected={selectionHidden ? showSelectedInList : undefined}
                onSelect={handleSelectMatter}
                onCreate={() => openCreate({ withContext: true })}
                onManageTags={() => setDialog('tags')}
                rowMenuItems={rowMenuItems}
              />
            </div>
          </div>
        </div>
        <div className={cn('min-h-0', !contentPaneVisible && 'max-[880px]:hidden')}>
          {resolvingTarget ? (
            <MatterDetailSkeleton />
          ) : tab === 'board' ? (
            liveFailed ? (
              <QueryErrorState
                fill
                title={t('matters.error.listTitle')}
                hint={t('matters.error.listHint')}
                onRetry={retryLive}
              />
            ) : livePending || onlyArchived === null ? (
              // 看板冷启动 —— 不出真看板：`matters=[]` 时四个 tile 全是 0、关注区还会显示一句
              // 「全部处理完了」，那是**误导性空态**（与清单的「暂无事项」同一类问题）。
              <MatterBoardSkeleton />
            ) : (
              <MatterFocus
                matters={liveMatters}
                signals={attentionItems}
                updates={updateIndex}
                now={now}
                onSelect={showMatter}
                onReview={(matter, updateId) => {
                  showMatter(matter)
                  setReviewTarget({ matterId: matter.public_id, updateId })
                }}
                onSignal={handleAttentionAction}
                onJump={jumpToQuickFilter}
                onRetryAttention={onRetryAttention}
                reviewUnavailable={reviewUnavailable}
                attentionPending={attentionPending}
                reviewPending={reviewPending}
                onCreateFirst={liveMatters.length === 0 ? () => openCreate() : undefined}
                onOpenArchived={
                  onlyArchived !== false
                    ? () => {
                        clearFiltersKeepingSelection('archived')
                        setTab('list')
                      }
                    : undefined
                }
                onRetryArchived={onlyArchived === 'unknown' ? retryArchived : undefined}
                partial={livePartial}
              />
            )
          ) : selectedId ? (
            <MatterDetail
              matterId={selectedId}
              onBack={() => selectMatter(null)}
              onRemoved={() => closeRemoved(selectedId)}
              onLifecycleLeave={handleLifecycleLeave}
              onLifecycleUndone={handleLifecycleUndone}
              navigationMatterIds={visibleIds}
              // E10③—— 并排可见时不传 onNavigateMatter：MatterDetail 的
              // `showNavigation` 判据里 `Boolean(onNavigateMatter)` 是硬门槛，undefined
              // 就等于「没有导航能力」，上/下切换钮整体不渲染（MatterDetail 内部逻辑一字
              // 不动，从调用方把控制权收掉）。
              onNavigateMatter={
                // 详情上/下条 = J/K 同语义：原位换目标（replace），不涨标签数。
                stackedLayout
                  ? (matterId) => selectMatter(matterId, { mode: 'replace' })
                  : undefined
              }
              initialReviewId={
                reviewTarget && reviewTarget.matterId === selectedId ? reviewTarget.updateId : null
              }
              onReviewOpened={() => setReviewTarget(null)}
            />
          ) : scopePending ? (
            // 冷启动还没有行 ⇒ 也还没有选中项，这时候的「未选中事项」是误导（用户什么都
            // 还没来得及点）。与清单列同步出骨架，等行到了冷启动初选会自己选中一条。
            <MatterDetailSkeleton />
          ) : (
            <div className="flex h-full flex-col">
              <EmptyState
                fill
                icon={<DetailEmptyIcon size={22} />}
                title={t('matters.detail.empty')}
              />
            </div>
          )}
        </div>
      </div>

      <MatterCreateDialog
        open={dialog === 'create'}
        busy={create.isPending}
        onClose={() => setDialog(null)}
        defaults={createDefaults}
        tagDefinitions={tagDefinitions}
        onCreate={(input, clearDraft) => create.mutate({ input, clearDraft })}
        onUseExisting={(candidate) => {
          setDialog(null)
          showMatter(candidate.matter)
        }}
      />
      <MatterTagManagerModal
        open={dialog === 'tags'}
        tags={tagDefinitions}
        onOpenChange={(open) => setDialog(open ? 'tags' : null)}
      />
    </div>
  )
}
