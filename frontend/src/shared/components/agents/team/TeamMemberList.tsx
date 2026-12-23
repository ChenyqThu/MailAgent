// 团队页左侧的成员清单，侧栏悬停预览也用它。
//
// 分组按**内置 / 自定义**，不按运行状态：状态每行自己写了，拿它当分组会让同一个成员今天在
// 这组明天在那组。每行两行字：名字；待批、工作中、上次失败、启用或停用里最要紧的一个。
// 「工作中」只给有真实 run 读态的成员（hasLiveRunState，经 useAgentRuns 第一行 9 值域）。

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useAssistantIdentity } from '@shared/assistant/assistantIdentity'
import { ChevronDown } from '@shared/components/icons'
import { contactKeysYield } from '@shared/components/contacts/useContactKeyboardNav'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { useCursorMenu } from '@shared/components/library/cursorMenu'
import { CollapsibleRegion } from '@shared/components/ui/collapsible'
import { ListRow, type ListRowMenuEvent } from '@shared/components/ui/ListRow'
import { Popmenu } from '@shared/components/ui/Popmenu'
import { StatusText } from '@shared/components/ui/StatusText'
import { useEnvStore } from '@shared/state/env'
import { useTeamGroupCollapse, type TeamGroupKey } from '@shared/state/team-group-collapse'

import { AgentAvatar } from '../AgentAvatar'
import { OFFICIAL_ASSISTANT_AVATAR } from '../agentAvatarIdentity'
import { MAIN_ASSISTANT_SEED, envFlagOn } from '../shared'
import { useAgentPendingCount, useAgentRuns, useCustomAgentsEnabled } from '../hooks'
import { EARLIEST_PENDING_RECORD } from '../navigation'
import { runErrorText } from '@shared/lib/runErrorText'
import { MAIN_DRAFT_KEY, MATTER_FOLLOWUP_DRAFT_KEY, useHasUnsaved } from '../settings/settingsDraft'
import type { StartOptions } from '../useRunNowWithFeedback'
import { memberMenuItems } from './memberMenu'
import { TeamCreateMenu, UnmetDependencyNotice, type UnmetDependency } from './TeamCreateMenu'
import { memberAvatarSeed, memberTitle, type TeamMember, type TeamViewTab } from './teamMembers'
import { useMemberActions } from './useMemberActions'

function MemberRow({
  member,
  title,
  selected,
  tabStop,
  pending,
  onSelect,
  onMenu
}: {
  member: TeamMember
  title: string
  selected: boolean
  /** Tab 只停在一行上，其余用方向键走。 */
  tabStop: boolean
  /** 有几次运行在等用户批准。 */
  pending: number
  /** `failedRecord` = 上次运行失败时那条记录的 key，点这一行直接打开它。 */
  onSelect: (failedRecord: string | null) => void
  onMenu?: (event: ListRowMenuEvent) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const identity = useAssistantIdentity()
  const rowRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  // 「工作中」判据：仅 hasLiveRunState 成员查最近一次 run（9 值域第一行）；其余成员
  // 传 null = 不发请求（r8 §D：它们运行中不广播事件，硬标就是装饰）。
  const { runs } = useAgentRuns(member.hasLiveRunState ? memberAgentId(member) : null, 1)
  const draftKey =
    member.ref.kind === 'agent'
      ? member.ref.agentId
      : member.ref.kind === 'main'
        ? MAIN_DRAFT_KEY
        : MATTER_FOLLOWUP_DRAFT_KEY
  const unsaved = useHasUnsaved(draftKey)
  const lastRun = runs[0] ?? null
  const lastState = lastRun?.state ?? null
  const working = lastState === 'running' || lastState === 'queued'

  // 启停色：预处理行的 enabled 列无意义（绑全局 LLM_AGENT_ENABLED）；项目周报还叠
  // env 总闸。主 Agent 恒在线。
  const llmAgentOn = useEnvStore((s) =>
    s.state.status === 'ready'
      ? envFlagOn(s.state.snapshot.values['LLM_AGENT_ENABLED'] ?? '')
      : false
  )
  const progressMasterOn = useEnvStore((s) =>
    s.state.status === 'ready'
      ? envFlagOn(s.state.snapshot.values['PROJECT_PROGRESS_SYNC_ENABLED'] ?? '')
      : false
  )
  const enabled =
    member.ref.kind === 'main' || member.ref.kind === 'matterFollowup'
      ? true
      : member.cfg?.type === 'preprocess'
        ? llmAgentOn
        : member.cfg?.type === 'project_progress'
          ? progressMasterOn && (member.cfg?.enabled ?? false)
          : (member.cfg?.enabled ?? false)
  // 自己的开关开着、只是总开关没开：写「已停用」会和操作条上开着的开关矛盾。
  const masterOff =
    member.cfg?.type === 'project_progress' && member.cfg.enabled && !progressMasterOn
  // 停用的成员不再跑，上次失败也不再是要处理的事。
  const lastFailed = enabled && lastState === 'failed'

  const state =
    pending > 0 ? 'pending' : working ? 'working' : lastFailed ? 'failed' : enabled ? 'on' : 'off'
  // 🔴 事项跟进没有全局启停位：跑不跑由**每件事**自己的跟进规则决定。渲染成「已停用」
  // 就是撒谎，渲染成「已启用」也不对 —— 说清开关在哪一层。
  const statusText =
    member.ref.kind === 'main'
      ? t('agents.mainAgent.badge')
      : member.ref.kind === 'matterFollowup'
        ? t('team.matterFollowup.badge')
        : {
            pending: t('team.list.pending', { n: pending }),
            working: t('team.list.working'),
            failed: t('team.list.lastFailed'),
            on: t('agents.card.enabled'),
            off: t(masterOff ? 'team.list.masterOff' : 'agents.card.disabled')
          }[state]
  const failedReason =
    state === 'failed' && lastRun?.error ? runErrorText(lastRun.error, t) : undefined
  const isMain = member.ref.kind === 'main'

  return (
    <ListRow
      ref={rowRef}
      data-team-member={member.key}
      selected={selected}
      onOpen={() => onSelect(lastFailed && lastRun ? `run:${lastRun.jobId}` : null)}
      onMenu={onMenu}
      buttonProps={{ tabIndex: tabStop ? 0 : -1 }}
      leading={
        <AgentAvatar
          agentId={isMain ? MAIN_ASSISTANT_SEED : memberAvatarSeed(member)}
          config={isMain ? (identity.avatar ?? OFFICIAL_ASSISTANT_AVATAR) : member.cfg?.avatar}
          size={32}
          title={title}
        />
      }
      title={<span title={title}>{title}</span>}
      description={
        <span className="flex min-w-0 items-center gap-1.5">
          {unsaved && (
            <>
              <span className="shrink-0" data-member-unsaved>
                {t('agentSettings.unsaved')}
              </span>
              <span aria-hidden>·</span>
            </>
          )}
          <StatusText
            tone={state === 'pending' ? 'warn' : state === 'failed' ? 'fail' : 'neutral'}
            title={failedReason}
            data-member-state={state}
          >
            {statusText}
          </StatusText>
          {failedReason !== undefined && <span className="sr-only">{failedReason}</span>}
        </span>
      }
    />
  )
}

/** 右键打开的菜单。只在打开时挂载：里面的操作要用到路由。 */
function MemberMenu({
  member,
  title,
  anchorRef,
  onClose,
  onOpenTab,
  onRun
}: {
  member: TeamMember
  title: string
  anchorRef: React.RefObject<HTMLSpanElement | null>
  onClose: () => void
  onOpenTab: (member: TeamMember, tab: TeamViewTab) => void
  onRun: (member: TeamMember, run: (opts?: StartOptions) => void) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const actions = useMemberActions(member)
  return (
    <Popmenu
      open
      onClose={onClose}
      ariaLabel={title}
      portal
      width={200}
      maxHeight={440}
      triggerRef={anchorRef}
      items={memberMenuItems(t, member, actions, {
        tab: null,
        onTab: (tab) => onOpenTab(member, tab),
        onRun: (run) => onRun(member, run)
      })}
    />
  )
}

function memberAgentId(member: TeamMember): string | null {
  return member.ref.kind === 'agent' ? member.ref.agentId : null
}

export function TeamMemberList({
  members,
  selectedKey,
  onSelect,
  isLoading,
  isError,
  onReload,
  fluid,
  onOpenTab,
  onRun,
  showCreate = false,
  onCreate,
  onImported
}: {
  members: readonly TeamMember[]
  /** 选中成员 key；null = 选中的是「新建」态。 */
  selectedKey: string | null
  /** `record` = 直接打开的那条记录：有运行在等批准时是等得最久的那一条，点了上次失败的成员时
   *  是那条失败记录。`byKeyboard` = 用 J / K 或方向键走过来的，焦点要留在清单里。 */
  onSelect: (member: TeamMember, record: string | null, byKeyboard?: boolean) => void
  isLoading: boolean
  /** 除了「主助手」和「事项跟进」，其他成员都没读到。 */
  isError?: boolean
  onReload?: () => void
  /** 窄窗单栏：占满宽、去右分割线（ReportsPage 同款）。 */
  fluid?: boolean
  /** 右键菜单里的「切到某一档」和「立即运行」。不给就没有右键菜单（侧栏的悬停预览）。 */
  onOpenTab?: (member: TeamMember, tab: TeamViewTab) => void
  onRun?: (member: TeamMember, run: (opts?: StartOptions) => void) => void
  /** 「＋」菜单（MAILAGENT_CUSTOM_AGENTS_ENABLED 门控，design §8.4）。 */
  showCreate?: boolean
  onCreate?: () => void
  /** 导入 / 模板落地后的流转（同新建：选中新成员落设置档）。 */
  onImported?: (agentId: string) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const identity = useAssistantIdentity()
  const mainName = identity.name ?? t('chat.title')
  const pendingByAgent = useAgentPendingCount(useCustomAgentsEnabled()).byAgent
  const incomplete = isLoading || isError === true
  const builtin = members.filter((m) => m.group === 'builtin')
  const custom = members.filter((m) => m.group === 'custom')

  // task 09-02 misc08 —— 分组标题变可点击折叠头，折叠态记 localStorage（`mailagent.
  // team.groupsCollapsed`，先例 EmailList 日期分组）。`CollapsibleRegion` 恒挂载内容
  // （只是 height:0 + inert），选中成员即便所在组被折叠也不丢选中态。
  const collapsedMap = useTeamGroupCollapse((s) => s.collapsed)
  const toggleGroup = useTeamGroupCollapse((s) => s.toggle)
  const isGroupCollapsed = (key: TeamGroupKey): boolean => collapsedMap[key] === true

  const pendingOf = (m: TeamMember): number => pendingByAgent[memberAgentId(m) ?? ''] ?? 0
  const visible = [
    ...(isGroupCollapsed('builtin') ? [] : builtin),
    ...(isGroupCollapsed('custom') ? [] : custom)
  ]
  const selectedIndex = visible.findIndex((m) => m.key === selectedKey)
  const tabStopKey = visible[Math.max(selectedIndex, 0)]?.key
  const listRef = useRef<HTMLDivElement>(null)
  const move = (event: KeyboardEvent, offset: -1 | 1): boolean => {
    if (contactKeysYield(event.target)) return false
    // 焦点不在清单里时，上下键是在滚动设置页或记录，不能换成员。
    if (event.key.startsWith('Arrow') && !listRef.current?.contains(event.target as Node))
      return false
    const next = selectedIndex < 0 ? visible[0] : visible[selectedIndex + offset]
    if (next === undefined) return false
    event.preventDefault()
    onSelect(next, pendingOf(next) > 0 ? EARLIEST_PENDING_RECORD : null, true)
    // 焦点跟着走：按回车就是点这一行，也免得留在随旧成员一起消失的控件上。
    listRef.current
      ?.querySelector<HTMLElement>(`[data-team-member="${CSS.escape(next.key)}"] [data-row-main]`)
      ?.focus({ preventScroll: true })
    return true
  }
  useKeymapShortcut('agentsNavDown', (event) => move(event, 1))
  useKeymapShortcut('agentsNavUp', (event) => move(event, -1))

  const titleFor = (m: TeamMember): string =>
    memberTitle(m, mainName, t('agents.custom.runs.unknownAgent'), t('team.matterFollowup.title'))
  const menu = useCursorMenu<string>()
  const menuMember = members.find((m) => m.key === menu.payload)
  const [unmet, setUnmet] = useState<UnmetDependency[] | null>(null)

  const group = (
    key: TeamGroupKey,
    labelKey: string,
    rows: readonly TeamMember[]
  ): React.ReactElement => {
    const expanded = !isGroupCollapsed(key)
    const bodyId = `team-group-${key}`
    return (
      <section>
        <button
          type="button"
          onClick={() => toggleGroup(key)}
          aria-expanded={expanded}
          aria-controls={bodyId}
          data-collapsed={!expanded}
          className="group-header w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70"
        >
          <ChevronDown className="group-chev" aria-hidden />
          <span>{t(labelKey)}</span>
          {!incomplete && <span className="group-count">{rows.length}</span>}
        </button>
        <CollapsibleRegion expanded={expanded} id={bodyId}>
          {rows.map((m) => {
            const pending = pendingOf(m)
            return (
              <MemberRow
                key={m.key}
                member={m}
                title={titleFor(m)}
                selected={m.key === selectedKey}
                tabStop={m.key === tabStopKey}
                pending={pending}
                onSelect={(failedRecord) =>
                  onSelect(m, pending > 0 ? EARLIEST_PENDING_RECORD : failedRecord)
                }
                onMenu={onOpenTab && onRun && ((event) => menu.openAt(event, m.key))}
              />
            )
          })}
          {rows.length === 0 && !incomplete && (
            <p className="px-4 py-2.5 text-aux text-ink-fg-2">{t('team.list.customEmpty')}</p>
          )}
        </CollapsibleRegion>
      </section>
    )
  }

  return (
    <div
      ref={listRef}
      data-team-member-list
      className="flex h-full shrink-0 flex-col"
      style={{
        // 宽读 `--app-second-w`（团队域自己的记忆，外壳在 TeamWorkspace）。
        width: fluid ? '100%' : 'var(--app-second-w, 336px)',
        borderRight: fluid ? 'none' : '1px solid var(--hairline)'
      }}
    >
      <div className="flex shrink-0 items-center gap-2 pb-2 pl-4 pr-2.5 pt-2.5">
        <h2 className="min-w-0 flex-1 truncate text-body font-semibold leading-7 text-ink-fg">
          {t('nav.domain.team')}
          {!incomplete && (
            <span className="ml-2 text-aux font-normal tabular-nums text-ink-fg-2">
              {members.length}
            </span>
          )}
        </h2>
        {showCreate && onCreate && onImported && (
          <TeamCreateMenu
            searchMissing={!incomplete && !members.some((m) => m.cfg?.type === 'search')}
            onCreate={onCreate}
            onImported={onImported}
            onUnmet={setUnmet}
          />
        )}
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {group('builtin', 'team.list.builtin', builtin)}
        {isLoading && (
          <div role="status" aria-label={t('agents.reports.loading')} data-member-skeleton>
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-2.5 px-4 py-2.5">
                <span className="size-8 shrink-0 animate-pulse rounded-full bg-ink-3 motion-reduce:animate-none" />
                <Skeleton rows={2} width="1/2" className="flex-1" />
              </div>
            ))}
          </div>
        )}
        {isError === true && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-x-2 px-4 py-2.5 text-aux text-ink-fg-2"
            data-member-load-failed
          >
            {t('team.list.loadFailed')}
            <button
              type="button"
              onClick={onReload}
              className="font-medium text-ink-fg underline-offset-2 hover:underline"
            >
              {t('common.reload')}
            </button>
          </div>
        )}
        {(custom.length > 0 || showCreate) && group('custom', 'team.list.custom', custom)}
        {unmet !== null && <UnmetDependencyNotice items={unmet} onClose={() => setUnmet(null)} />}
      </div>
      <span {...menu.anchorProps} />
      {menuMember !== undefined && onOpenTab && onRun && (
        <MemberMenu
          key={menuMember.key}
          member={menuMember}
          title={titleFor(menuMember)}
          anchorRef={menu.anchorRef}
          onClose={menu.close}
          onOpenTab={onOpenTab}
          onRun={onRun}
        />
      )}
    </div>
  )
}
