// task 08-27 P4a（lane team-shell）— 团队域工作台：清单（页面自管二级栏 336）+ 成员详情。
// 取代旧的「卡片网格 + 点卡开抽屉」形态。
//
// design §8.1 的两条硬规则在这里：
//   🔴 换成员恒回第一档（selectMember 里显式 reset —— 不是「保持上次视图」）。
//   🔴 当前档不在新成员可选集里时纠正（clampMemberTab；主 Agent 只有设置档，
//      从别人的「执行」档切过去不能白屏）。
// 例外：每位成员上次选中的那条记录记着，再回到「执行」档时还在原处。

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, MessageSquare } from 'lucide-react'

import { useAssistantIdentity } from '@shared/assistant/assistantIdentity'
import { useListContinuity } from '@shared/hooks/useListContinuity'
import { cn } from '@shared/lib/cn'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { navEntry, navigateToNavEntry } from '@shared/navigation/registry'
import { useEnvStore } from '@shared/state/env'
import { toastInfo } from '@shared/state/toast'
import type { ReportAgentConfig } from '@shared/api/types'
import { useHistoryPage } from '@shared/navigation/useNavHistory'
import { useMainBreadcrumb } from '@shared/state/main-breadcrumb'
import { useDomainCollapsed } from '@shared/state/nav-shell'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { HoverTip } from '@shared/components/ui/HoverTip'

import { AgentAvatar } from '../AgentAvatar'
import { OFFICIAL_ASSISTANT_AVATAR } from '../agentAvatarIdentity'
import { MAIN_ASSISTANT_SEED, memberRefKey } from '../shared'
import { ComposerAutoFocusContext } from '../composerAutoFocus'
import { useCustomAgentsEnabled, useNarrow, useReportConfig } from '../hooks'
import { useAgentsNavigation, type AgentCreatePrefill } from '../navigation'
// 接缝收口（lane agent-config 已落盘）：设置档挂正式的配置页骨架（八区注册），
// 新建走它 re-export 的 CustomAgentCreateView（design §8.4：新建只有设置档）。
import { AgentSettingsView, CustomAgentCreateView } from '../settings/AgentSettingsView'
import { SettingsChromeContext } from '../settings/chrome'
import { readTriggerForm } from '../settings/customTriggerForm'
import { TeamMemberCommands } from './TeamMemberCommands'
import { TeamMemberList } from './TeamMemberList'
import { TeamRecordPane } from './TeamRecordPane'
import {
  clampMemberTab,
  deriveTeamMembers,
  findMemberByAgentId,
  memberAvatarSeed,
  memberTitle,
  type TeamMember,
  type TeamViewTab
} from './teamMembers'

/** 记录列强制收起断点：rail 56 + 清单 336 + 记录列 216 = 608，窗口再窄详情就没法看
 *  （minWidth 940 时详情只剩 332）——判据与二级栏窄窗让位同构。 */
const RECORD_FORCE_COLLAPSE_BELOW = 1024

function MemberDetail({
  member,
  title,
  tab,
  onTab,
  recordCollapsed,
  onToggleRecordCollapsed,
  forcedRecordCollapsed,
  initialPicked,
  onPicked,
  onPickSource,
  focusSessionId,
  focusRecordKey,
  onFocusConsumed,
  onBack
}: {
  member: TeamMember
  title: string
  tab: TeamViewTab
  onTab: (tab: TeamViewTab) => void
  recordCollapsed: boolean
  onToggleRecordCollapsed: () => void
  forcedRecordCollapsed: boolean
  /** 这位成员上次选中的记录，以及选中时的回报（见 TeamRecordPane）。 */
  initialPicked: string | null
  onPicked: (key: string) => void
  onPickSource: (byKeyboard: boolean) => void
  /** 记录直达要选中的那条记录（通知深链）；null = 无，记录列走它自己的默认落点。 */
  focusSessionId: number | null
  /** 同上，按记录 key 点名（见 navigation.ts 的 targetRecordKey）。 */
  focusRecordKey: string | null
  onFocusConsumed: () => void
  /** 窄窗单栏时的返回入口；宽窗不传。 */
  onBack?: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const identity = useAssistantIdentity()
  const goChat = (): void => navigateToNavEntry(navigate, navEntry('sessions'))

  const recordLabel = member.canChat
    ? t('team.tabs.chat')
    : // 事项跟进：这一档里一条执行台账都没有（跟进 run 的归宿是那件事的页面），
      // 列的全是事项会话 —— 标「执行」是撒谎，与记录列标题同一句文案。
      member.recordSource === 'matter'
      ? t('team.record.listTitleMatter')
      : t('team.tabs.record')
  const tabOptions = member.tabs.map((tabId) => ({
    value: tabId,
    label: tabId === 'settings' ? t('team.tabs.settings') : recordLabel
  }))

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-team-member-detail={member.key}>
      <TeamMemberCommands
        member={member}
        title={title}
        tab={tab}
        recordLabel={recordLabel}
        onTab={onTab}
      />
      {/* 页头：头像 + 名 + 视图档；主 Agent 给「去对话」（它就是全局对话本身，无记录档）。 */}
      <div className="flex h-[52px] shrink-0 items-center gap-2.5 border-b border-ink-border px-4">
        {onBack != null && <BackToListButton onBack={onBack} />}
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
        <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-fg">{title}</h2>
        {member.ref.kind === 'main' && (
          <button
            type="button"
            onClick={goChat}
            data-go-chat
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-ink-border px-2.5 text-meta font-medium text-ink-fg-1 transition-colors duration-fast hover:bg-ink-4 hover:text-ink-fg"
          >
            <MessageSquare size={12} strokeWidth={2} />
            {t('team.goChat')}
          </button>
        )}
        {member.tabs.length > 1 && (
          <SegmentedControl
            value={tab}
            onChange={(v) => onTab(v as TeamViewTab)}
            ariaLabel={t('team.tabs.aria')}
            options={tabOptions}
          />
        )}
      </div>
      {tab === 'record' ? (
        <TeamRecordPane
          key={member.key}
          member={member}
          memberTitle={title}
          collapsed={recordCollapsed}
          onToggleCollapsed={onToggleRecordCollapsed}
          forcedCollapsed={forcedRecordCollapsed}
          initialPicked={initialPicked}
          onPicked={onPicked}
          onPickSource={onPickSource}
          focusSessionId={focusSessionId}
          focusRecordKey={focusRecordKey}
          onFocusConsumed={onFocusConsumed}
        />
      ) : (
        // 🔴 这里不再滚动：配置页骨架自带滚动容器，外面再套一层 overflow-y-auto 就是
        // 两条滚动条（骨架 height:100% 时外层恒不溢出而白留一条；一旦上面那句说明把内容
        // 顶高，两层就同时可滚）。收敛成一层：这里只做 flex 列，滚动交给骨架。
        <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-team-settings>
          {/* 搜索 Agent：零执行台账（主 session 拍板偏离 design §8.0），设置档顶部一句说明。 */}
          {member.noChatReasonKey != null && !member.tabs.includes('record') && (
            <div
              className="shrink-0 border-b border-ink-border-soft px-4 py-2 text-meta leading-relaxed text-ink-fg-2"
              data-no-chat-reason
            >
              {t(member.noChatReasonKey, { key: shortcutDisplay('commandPalette') ?? '' })}
            </div>
          )}
          <AgentSettingsView member={member.ref} />
        </div>
      )}
    </div>
  )
}

const EMBEDDED_CHROME = { embedded: true }

/** 已经在跟进这条线程的自定义 Agent。 */
function threadFollower(
  agents: readonly ReportAgentConfig[],
  threadKey: string
): ReportAgentConfig | null {
  return (
    agents.find(
      (cfg) =>
        cfg.type === 'custom' &&
        readTriggerForm(cfg.trigger).entries.some(
          (entry) => entry.kind === 'email_filter' && entry.thread_ids?.includes(threadKey)
        )
    ) ?? null
  )
}

/** 窄窗单栏时详情页头的返回按钮。 */
function BackToListButton({ onBack }: { onBack: () => void }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <HoverTip asChild text={t('agents.reports.backToList')} side="bottom">
      <button
        type="button"
        onClick={onBack}
        aria-label={t('agents.reports.backToList')}
        data-team-back
        className="grid size-8 shrink-0 place-items-center rounded-md text-ink-fg-1 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
      >
        <ChevronLeft size={16} strokeWidth={2} />
      </button>
    </HoverTip>
  )
}

/** 前进后退里「正在新建」这一条的标识。 */
const NEW_AGENT_ITEM = 'new'

export function TeamWorkspace(): React.ReactElement {
  const { t } = useTranslation()
  const { agents, isLoading, isError, refetch } = useReportConfig()
  const members = useMemo(() => deriveTeamMembers(agents), [agents])
  const identity = useAssistantIdentity()
  const mainName = identity.name ?? t('chat.title')

  // env store 默认 idle（仅设置页 SettingsShell mount 时 refresh，见 env.ts 头注释）；
  // 团队页的启停徽标（TeamMemberList）与设置档 enable/model 预填（Preprocess/
  // ProjectProgressSettings）都读它，没开过设置页的会话里会恒灰/恒 stale。P4a 从
  // AgentsTab 迁移到本组件时丢了这段 mount 补丁（见 git show f49a447d^ 同名注释），
  // 08-31 回归修复：进团队页主动拉一次。
  useEffect(() => {
    if (useEnvStore.getState().state.status === 'idle') void useEnvStore.getState().refresh()
  }, [])

  const narrow = useNarrow()
  const forcedRecordCollapsed = useNarrow(RECORD_FORCE_COLLAPSE_BELOW)
  // 清单列 = 团队域的「二级栏」：折叠态读 nav-shell store（09-01 侧栏批，按域一份）。
  const listCollapsed = useDomainCollapsed('agents')

  const [selectedKey, setSelectedKey] = useState<string>(members[0].key)
  const [tab, setTab] = useState<TeamViewTab>(members[0].tabs[0])
  const [recordCollapsed, setRecordCollapsed] = useState(false)
  const [mobileDetail, setMobileDetail] = useState(false)
  // 记录直达的目标（会话 id 或记录 key）：记录列找到那一行即回钩清空。
  const [focusSessionId, setFocusSessionId] = useState<number | null>(null)
  const [focusRecordKey, setFocusRecordKey] = useState<string | null>(null)
  const clearFocus = useCallback(() => {
    setFocusSessionId(null)
    setFocusRecordKey(null)
  }, [setFocusSessionId, setFocusRecordKey])
  // 新建自定义 Agent 态（design §8.4：新建走设置，只有设置档，保存后才有对话）。
  const [creating, setCreating] = useState(false)

  const [pickedRecords, setPickedRecords] = useState<Readonly<Record<string, string>>>({})
  // 用按键换成员或记录时，对话输入框不抢焦点。
  const [byKeyboard, setByKeyboard] = useState(false)

  const member = members.find((m) => m.key === selectedKey) ?? members[0]
  // 纠正：当前档不在该成员可选集（深链/自定义行被删后回落）→ 落它的第一档。
  const effectiveTab = clampMemberTab(member, tab)

  // 🔴 换成员恒回第一档 —— 不是「保持上次视图」（design §8.1 容易漏的第 1 条）。
  // 例外：它有运行在等批准、或上次运行失败了，直接落到那一条。
  const selectMember = (m: TeamMember, record: string | null, keyboard: boolean): void => {
    setSelectedKey(m.key)
    setByKeyboard(keyboard)
    setTab(record !== null ? 'record' : m.tabs[0])
    // 手动换成员 = 放弃深链的记录目标；留着它会在新成员的记录列里乱选一行。
    setFocusSessionId(null)
    setFocusRecordKey(record)
    // 窄窗里详情会盖掉清单：用按键走的时候先留在清单，回车再打开。
    if (narrow && !keyboard) setMobileDetail(true)
  }

  // 跨页直达：store 点名 agent id → 选中该成员。两种目标 —— 通讯录「去配置」落设置档；
  // agent 执行终态通知（09-02）另点名一个 session id，落记录档并把它交给记录列去选中。
  // 🔴 等配置读到手再消费（查询在途或失败时消费 = 深链被吃掉）；
  // 目标不在（老库没播种）时只清 intent。
  const navigationTargetAgentId = useAgentsNavigation((state) => state.targetAgentId)
  const navigationTargetRecordSessionId = useAgentsNavigation(
    (state) => state.targetRecordSessionId
  )
  const navigationTargetRecordKey = useAgentsNavigation((state) => state.targetRecordKey)
  const clearAgentsNavigation = useAgentsNavigation((state) => state.clear)
  const configReady = !isLoading && !isError
  const navKey =
    navigationTargetAgentId !== null && configReady
      ? `${navigationTargetAgentId}:${navigationTargetRecordSessionId ?? navigationTargetRecordKey ?? ''}`
      : null
  const [handledNavKey, setHandledNavKey] = useState<string | null>(null)
  if (navKey !== null && navKey !== handledNavKey) {
    setHandledNavKey(navKey)
    const target = findMemberByAgentId(members, navigationTargetAgentId!)
    if (target) {
      setCreating(false)
      setSelectedKey(target.key)
      setTab(
        navigationTargetRecordSessionId != null || navigationTargetRecordKey != null
          ? 'record'
          : 'settings'
      )
      // 记录列自己按 entries 找那一行（数据可能还在途）—— 这里只把目标递过去。
      setFocusSessionId(navigationTargetRecordSessionId)
      setFocusRecordKey(navigationTargetRecordKey)
      if (narrow) setMobileDetail(true)
    }
  } else if (navKey === null && handledNavKey !== null) {
    setHandledNavKey(null)
  }
  useEffect(() => {
    if (navigationTargetAgentId === null || !configReady) return
    clearAgentsNavigation()
  }, [navigationTargetAgentId, configReady, clearAgentsNavigation])

  // 新建入口的门控与流转。表单本体 = agent-config lane 的 CustomAgentCreateView；
  // 创建成功 → 选中新成员落设置档。
  const customAgentsEnabled = useCustomAgentsEnabled()
  // 从别处带着内容来新建时的预填；从清单里点「新成员」是空白新建。
  const [createPrefill, setCreatePrefill] = useState<AgentCreatePrefill | null>(null)
  const startCreate = (prefill: AgentCreatePrefill | null = null): void => {
    setCreating(true)
    setCreatePrefill(prefill)
    if (narrow) setMobileDetail(true)
  }
  const createRequested = useAgentsNavigation((state) => state.createRequested)
  const requestedPrefill = useAgentsNavigation((state) => state.createPrefill)
  const [handledCreate, setHandledCreate] = useState(false)
  // 从邮件线程建跟进：这条线程已经有自定义 Agent 在跟进时，打开那一个，不再建第二个。
  // 要等配置读到手才知道有没有；读失败就照常新建。
  const prefillTrigger = requestedPrefill?.trigger
  const followThread =
    prefillTrigger?.kind === 'email_filter' ? (prefillTrigger.thread_ids?.[0] ?? null) : null
  const waitForConfig = createRequested && followThread !== null && isLoading
  if (createRequested !== handledCreate && !waitForConfig) {
    setHandledCreate(createRequested)
    const follower =
      createRequested && followThread !== null ? threadFollower(agents, followThread) : null
    if (follower) {
      setCreating(false)
      setSelectedKey(memberRefKey({ kind: 'agent', agentId: follower.id }))
      setTab('settings')
      setFocusSessionId(null)
      setFocusRecordKey(null)
      if (narrow) setMobileDetail(true)
      toastInfo(
        t('agents.custom.followup.exists', {
          name: follower.title || t('agents.custom.runs.unknownAgent')
        })
      )
    } else if (createRequested) startCreate(requestedPrefill)
  }
  useEffect(() => {
    if (createRequested && handledCreate) clearAgentsNavigation()
  }, [createRequested, handledCreate, clearAgentsNavigation])
  const selectMemberAndStopCreating = (
    m: TeamMember,
    record: string | null,
    keyboard = false
  ): void => {
    setCreating(false)
    selectMember(m, record, keyboard)
  }
  const onPicked = useCallback(
    (recordKey: string) =>
      setPickedRecords((current) =>
        current[member.key] === recordKey ? current : { ...current, [member.key]: recordKey }
      ),
    [member.key]
  )
  // 删掉当前这个自定义 Agent 后选中相邻的一个，一个不剩就回主助手。
  const customKeys = useMemo(
    () => members.filter((m) => m.group === 'custom').map((m) => m.key),
    [members]
  )
  const selectAfterDelete = (key: string | null): void => {
    const next = members.find((m) => m.key === key) ?? members[0]
    setSelectedKey(next.key)
    setTab(next.tabs[0])
    clearFocus()
  }
  useListContinuity({
    ids: customKeys,
    selectedId: selectedKey,
    onSelect: selectAfterDelete,
    enabled: configReady
  })
  // 新建 / 导入 / 套模板落地后的统一流转：退出新建态 → 选中该行 → 落设置档。
  // （行本身要等 report.config 刷新才在 members 里；期间 member 回落主 Agent，
  //   设置档在它那儿也成立，刷新到达后自然对上。）
  const showAgentSettings = (agentId: string): void => {
    setCreating(false)
    setSelectedKey(memberRefKey({ kind: 'agent', agentId }))
    setTab('settings')
    // 同 selectMember：换了成员就放弃深链的记录目标。
    clearFocus()
  }

  const title = memberTitle(
    member,
    mainName,
    t('agents.custom.runs.unknownAgent'),
    t('team.matterFollowup.title')
  )
  // 主标签第二段 = 当前那位智能体（design §三「team → 当前智能体」）；新建态显 tile 同款标题。
  useMainBreadcrumb('agents', creating ? t('agents.custom.newTileTitle') : title)
  useHistoryPage(
    'agents',
    {
      item: creating ? NEW_AGENT_ITEM : member.key,
      pending: isLoading,
      view: { tab: effectiveTab, record: pickedRecords[member.key] ?? null, mobileDetail }
    },
    (item, saved) => {
      setCreating(item === NEW_AGENT_ITEM)
      if (item !== NEW_AGENT_ITEM) setSelectedKey(String(item))
      setTab(saved.tab)
      setFocusSessionId(null)
      setFocusRecordKey(saved.tab === 'record' ? saved.record : null)
      setMobileDetail(saved.mobileDetail)
    }
  )

  const list = (
    <TeamMemberList
      members={members}
      selectedKey={creating ? null : member.key}
      onSelect={selectMemberAndStopCreating}
      isLoading={isLoading}
      isError={isError}
      onReload={refetch}
      fluid={narrow}
      showCreate={customAgentsEnabled}
      createSelected={creating}
      onCreate={() => startCreate()}
      onImported={showAgentSettings}
    />
  )

  const createView = (
    <CustomAgentCreateView
      key={createPrefill?.key ?? ''}
      prefill={createPrefill}
      onCreated={showAgentSettings}
    />
  )
  const detail = creating ? (
    // 同设置档：滚动归骨架自己那层，这里只做 flex 列。宽窗没有外层页头，骨架标题照常在；
    // 窄窗单栏要能回到清单，外层给一条带返回的页头，骨架就不再重复标题。草稿照常保留。
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-team-create>
      {narrow ? (
        <>
          <div className="flex h-[52px] shrink-0 items-center gap-2.5 border-b border-ink-border px-4">
            <BackToListButton
              onBack={() => {
                setCreating(false)
                setMobileDetail(false)
              }}
            />
            <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-fg">
              {t('agents.custom.newTileTitle')}
            </h2>
          </div>
          <SettingsChromeContext.Provider value={EMBEDDED_CHROME}>
            {createView}
          </SettingsChromeContext.Provider>
        </>
      ) : (
        createView
      )}
    </div>
  ) : (
    <ComposerAutoFocusContext.Provider value={!byKeyboard}>
      <MemberDetail
        member={member}
        title={title}
        tab={effectiveTab}
        onTab={(next) => {
          setByKeyboard(false)
          setTab(next)
        }}
        recordCollapsed={recordCollapsed}
        onToggleRecordCollapsed={() => setRecordCollapsed((v) => !v)}
        forcedRecordCollapsed={forcedRecordCollapsed}
        initialPicked={pickedRecords[member.key] ?? null}
        onPicked={onPicked}
        onPickSource={setByKeyboard}
        focusSessionId={focusSessionId}
        focusRecordKey={focusRecordKey}
        onFocusConsumed={clearFocus}
        onBack={narrow ? () => setMobileDetail(false) : undefined}
      />
    </ComposerAutoFocusContext.Provider>
  )

  if (narrow) {
    return (
      <div className={cn('h-full w-full', mobileDetail ? 'flex min-h-0 flex-col' : '')}>
        {mobileDetail ? detail : list}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0">
      {/* 二级栏外壳（09-01 侧栏批）：宽读变量、折叠态 visibility hidden 不卸载。 */}
      <div
        className="nav-second-col"
        data-nav-second
        data-collapsed={listCollapsed ? 'true' : 'false'}
      >
        {list}
      </div>
      {detail}
    </div>
  )
}
