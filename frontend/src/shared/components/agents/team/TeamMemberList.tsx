// task 08-27 P4a（lane team-shell）— 团队域二级栏：智能体清单（页面自管列；宽读
// `--app-second-w`，09-01 侧栏批起是团队域自己的记忆值，默认 336）。
//
// 分组按**内置 / 自定义**（design §8.0：不按运行状态 —— 状态每行自己写了，拿它当分组
// 会让同一个成员今天在这组明天在那组）。每行：头像 + 名 + 状态点 + 一句状态文案。
// 状态点两档起步（主 session 拍板）：配置启停色 + 「工作中」仅对有真实 run 读态的成员
//（hasLiveRunState，经 useAgentRuns 第一行 9 值域）。

import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus } from 'lucide-react'

import { useAssistantIdentity } from '@shared/assistant/assistantIdentity'
import { contactKeysYield } from '@shared/components/contacts/useContactKeyboardNav'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { useEnvStore } from '@shared/state/env'
import { useTeamGroupCollapse, type TeamGroupKey } from '@shared/state/team-group-collapse'

import { AgentAvatar } from '../AgentAvatar'
import { OFFICIAL_ASSISTANT_AVATAR } from '../agentAvatarIdentity'
import { MAIN_ASSISTANT_SEED, envFlagOn } from '../shared'
import { useAgentPendingCount, useAgentRuns, useCustomAgentsEnabled } from '../hooks'
import { EARLIEST_PENDING_RECORD } from '../navigation'
import { runErrorText } from '@shared/lib/runErrorText'
import {
  CREATE_DRAFT_KEY,
  MAIN_DRAFT_KEY,
  MATTER_FOLLOWUP_DRAFT_KEY,
  useHasUnsaved
} from '../settings/settingsDraft'
import { TeamAgentImportEntries } from './TeamAgentImportEntries'
import { memberAvatarSeed, memberTitle, type TeamMember } from './teamMembers'
import { HoverTip } from '@shared/components/ui/HoverTip'

/** 设置里有没保存的改动。 */
function UnsavedMark({ draftKey }: { draftKey: string }): React.ReactElement | null {
  const { t } = useTranslation()
  const textClass = useCjkMonoSwap('text-micro')
  if (!useHasUnsaved(draftKey)) return null
  return (
    <span className={cn(textClass, 'shrink-0 text-ink-fg-3')} data-member-unsaved>
      {t('agentSettings.unsaved')}
    </span>
  )
}

function MemberRow({
  member,
  title,
  selected,
  tabStop,
  pending,
  onSelect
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
  // 停用的成员不再跑，上次失败也不再是要处理的事。
  const lastFailed = enabled && lastState === 'failed'

  // 🔴 事项跟进没有全局启停位：跑不跑由**每件事**自己的跟进规则决定。渲染成「已停用」
  // 就是撒谎，渲染成「已启用」也不对 —— 说清开关在哪一层。
  const statusText =
    member.ref.kind === 'main'
      ? t('agents.mainAgent.badge')
      : member.ref.kind === 'matterFollowup'
        ? t('team.matterFollowup.badge')
        : pending > 0
          ? t('team.list.pending', { n: pending })
          : working
            ? t('team.list.working')
            : lastFailed
              ? t('team.list.lastFailed')
              : enabled
                ? t('agents.card.enabled')
                : t('agents.card.disabled')
  const failedReason = lastFailed && lastRun?.error ? runErrorText(lastRun.error, t) : undefined

  return (
    <button
      type="button"
      ref={rowRef}
      onClick={() => onSelect(lastFailed && lastRun ? `run:${lastRun.jobId}` : null)}
      data-team-member={member.key}
      tabIndex={tabStop ? 0 : -1}
      aria-current={selected || undefined}
      className={cn(
        'relative flex w-full items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left',
        'transition-colors duration-fast',
        selected
          ? 'border-[var(--hairline-strong)] bg-ink-fg/[0.07]'
          : 'border-transparent bg-transparent hover:bg-ink-fg/[0.03]'
      )}
    >
      {selected && (
        <span
          className="absolute bottom-2 left-0 top-2 w-[3px] rounded-sm"
          style={{ background: 'rgb(var(--c-accent))' }}
        />
      )}
      {member.ref.kind === 'main' ? (
        <AgentAvatar
          agentId={MAIN_ASSISTANT_SEED}
          config={identity.avatar ?? OFFICIAL_ASSISTANT_AVATAR}
          size={30}
          title={title}
        />
      ) : (
        <AgentAvatar
          agentId={memberAvatarSeed(member)}
          config={member.cfg?.avatar}
          size={30}
          title={title}
        />
      )}
      <span className="min-w-0 flex-1 truncate text-body font-medium text-ink-fg">{title}</span>
      <UnsavedMark draftKey={draftKey} />
      <span
        className={cn(
          'flex shrink-0 items-center gap-1.5 text-micro',
          pending > 0 ? 'text-warn' : lastFailed && !working ? 'text-fail' : 'text-ink-fg-3'
        )}
        title={pending === 0 && !working ? failedReason : undefined}
      >
        <span
          data-status-dot={
            pending > 0
              ? 'pending'
              : working
                ? 'working'
                : lastFailed
                  ? 'failed'
                  : enabled
                    ? 'on'
                    : 'off'
          }
          className={cn(
            'size-1.5 rounded-full',
            pending > 0
              ? 'bg-warn'
              : working
                ? 'animate-pulse bg-info'
                : lastFailed
                  ? 'bg-fail'
                  : enabled
                    ? 'bg-ok'
                    : 'bg-ink-fg/30'
          )}
        />
        {statusText}
      </span>
      {failedReason !== undefined && pending === 0 && !working && (
        <span className="sr-only">{failedReason}</span>
      )}
    </button>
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
  showCreate,
  createSelected,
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
  /** 「新建 Agent」入口（MAILAGENT_CUSTOM_AGENTS_ENABLED 门控，design §8.4）。 */
  showCreate?: boolean
  createSelected?: boolean
  onCreate?: () => void
  /** 导入 / 模板落地后的流转（同新建：选中新成员落设置档）。传了才渲染这两个次级入口。 */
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
      ?.querySelector<HTMLElement>(`[data-team-member="${CSS.escape(next.key)}"]`)
      ?.focus({ preventScroll: true })
    return true
  }
  useKeymapShortcut('agentsNavDown', (event) => move(event, 1))
  useKeymapShortcut('agentsNavUp', (event) => move(event, -1))

  const group = (
    key: TeamGroupKey,
    labelKey: string,
    rows: readonly TeamMember[],
    footer?: React.ReactNode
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
          className="flex w-full items-center gap-2 px-2.5 pb-1 pt-2 text-left text-micro font-medium uppercase tracking-wider text-ink-fg-3 transition-colors duration-fast hover:text-ink-fg-2"
        >
          <CollapseChevron expanded={expanded} size={10} />
          <span className="min-w-0 flex-1 truncate">{t(labelKey)}</span>
          {!incomplete && <span className="font-mono tabular-nums opacity-60">{rows.length}</span>}
        </button>
        <CollapsibleRegion expanded={expanded} id={bodyId}>
          <div className="flex flex-col gap-0.5">
            {rows.map((m) => {
              const pending = pendingOf(m)
              return (
                <MemberRow
                  key={m.key}
                  member={m}
                  title={memberTitle(
                    m,
                    mainName,
                    t('agents.custom.runs.unknownAgent'),
                    t('team.matterFollowup.title')
                  )}
                  selected={m.key === selectedKey}
                  tabStop={m.key === tabStopKey}
                  pending={pending}
                  onSelect={(failedRecord) =>
                    onSelect(m, pending > 0 ? EARLIEST_PENDING_RECORD : failedRecord)
                  }
                />
              )
            })}
            {footer}
          </div>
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
        // 宽读 `--app-second-w`（团队域自己的记忆，09-01 侧栏批；外壳在 TeamWorkspace）。
        width: fluid ? '100%' : 'var(--app-second-w, 336px)',
        borderRight: fluid ? 'none' : '1px solid rgb(var(--ink-border))'
      }}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-ink-border-soft px-3.5 pb-2.5 pt-3.5">
        <h2 className="text-body font-semibold text-ink-fg">{t('nav.domain.team')}</h2>
        {!incomplete && <span className="font-mono text-meta text-ink-fg-3">{members.length}</span>}
        {showCreate === true && (
          <HoverTip asChild text={t('team.list.newAgent')}>
            <button
              type="button"
              onClick={onCreate}
              aria-label={t('team.list.newAgent')}
              data-team-create-header
              className="ml-auto grid size-7 shrink-0 place-items-center rounded-md text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
            >
              <Plus size={15} strokeWidth={2} />
            </button>
          </HoverTip>
        )}
      </div>
      <div className="scrollbar-thin flex-1 overflow-y-auto p-2">
        <div className="flex flex-col gap-2.5">
          {group('builtin', 'team.list.builtin', builtin)}
          {isLoading && (
            <div
              role="status"
              aria-label={t('agents.reports.loading')}
              className="flex flex-col gap-0.5"
              data-member-skeleton
            >
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex items-center gap-2.5 px-2.5 py-2">
                  <span className="size-[30px] shrink-0 animate-pulse rounded-full bg-ink-3 motion-reduce:animate-none" />
                  <Skeleton rows={1} width="1/2" className="flex-1" />
                </div>
              ))}
            </div>
          )}
          {isError === true && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-x-2 px-2.5 py-2 text-meta text-ink-fg-2"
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
          {(custom.length > 0 || showCreate === true) &&
            group(
              'custom',
              'team.list.custom',
              custom,
              <>
                {showCreate === true && (
                  <button
                    type="button"
                    onClick={onCreate}
                    data-team-create-row
                    className={cn(
                      'relative flex w-full items-center gap-2.5 rounded-lg border border-dashed px-2.5 py-2 text-left',
                      'transition-colors duration-fast',
                      createSelected === true
                        ? 'border-[var(--hairline-strong)] bg-ink-fg/[0.07] text-ink-fg'
                        : 'border-ink-border text-ink-fg-2 hover:bg-ink-fg/[0.03] hover:text-ink-fg'
                    )}
                  >
                    <span className="grid size-[30px] shrink-0 place-items-center rounded-full border border-dashed border-ink-border text-ink-fg-3">
                      <Plus size={14} strokeWidth={2} />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-body font-medium">
                      {t('team.list.newAgent')}
                    </span>
                    <UnsavedMark draftKey={CREATE_DRAFT_KEY} />
                  </button>
                )}
                {/* 从零建之外的两条路：导入既有 Agent / 套模板（MAILAGENT_AGENT_PLUGINS 门控）。 */}
                {showCreate === true && onImported != null && (
                  <TeamAgentImportEntries onImported={onImported} />
                )}
              </>
            )}
        </div>
      </div>
    </div>
  )
}
