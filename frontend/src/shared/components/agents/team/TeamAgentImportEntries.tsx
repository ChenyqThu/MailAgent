// task 08-31 P4a 收尾 — 团队页恢复 Agent Plugin 的「导入」与「用模板创建」入口。
// P4a 把卡片网格换成团队页时只补了导出（CustomAgentSettings 危险区的「导出」），这两个
// 入口随旧 AgentsTab 一起丢了。
//
// 链路与旧 AgentsTab 一致：POST /report-agents/import，body 两形态
//   • { payload: <导出的 JSON> } —— 与设置页「导出」的 agent-*.json 互为逆操作
//   • { template: 'meeting_prep' | … } —— 后端 agent_templates 里的模板（见下方 TEMPLATES）
// （不是 SkillDraftsSection 那条 zip → importAgentPlugin 的技能包链，两者不同。）
// 落地恒 enabled=false 由后端保证（Agent Plugins 1.0 契约），前端不额外置位，只在提示里说明。
//
// 🔴 挂在清单列而不是新建表单里：导入成功要跳去新成员的设置档，新建表单会随之卸载，
//    「未满足依赖」提示挂在会被卸载的节点上等于没有（旧实现里网格是常驻的，抽屉才是浮层）。

import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ChevronDown, FileUp, X } from 'lucide-react'
import { useNavigate } from '@tanstack/react-router'

import type { ReportAgentConfig } from '@shared/api/types'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import {
  AI_TAB_ANCHOR_IDS,
  scrollToAnchorWhenReady
} from '@shared/components/settings/aiTabAnchors'
import { enumLabel } from '@shared/lib/enumLabel'
import { formatList } from '@shared/lib/formatList'
import { resolveApiBaseUrl } from '@shared/hooks/useLlmModels'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

import { useAgentPluginsEnabled, useCalendarTriggerState } from '../hooks'

/**
 * 出厂预设模板（0901）—— 与后端 src/agents/agent_templates.py 的 key 一一对应。
 * 新装机器没有任何 custom agent 时群聊候选池为空，这几项是「一键有队友」的入口。
 * 顺序即展示顺序；后端不认的 key 会 404，加行前先在 AGENT_TEMPLATES 里落条目。
 */
const TEMPLATES: ReadonlyArray<{
  key: string
  labelKey: string
  descriptionKey: string
  /** 触发条件靠日历，日历同步没开就跑不起来。 */
  needsCalendar?: boolean
}> = [
  {
    key: 'meeting_prep',
    labelKey: 'agents.custom.meetingPrepTemplate',
    descriptionKey: 'agents.custom.meetingPrepTemplateHint',
    needsCalendar: true
  },
  {
    key: 'mail_digest',
    labelKey: 'agents.custom.mailDigestTemplate',
    descriptionKey: 'agents.custom.mailDigestTemplateHint'
  },
  {
    key: 'followup_tracker',
    labelKey: 'agents.custom.followupTrackerTemplate',
    descriptionKey: 'agents.custom.followupTrackerTemplateHint'
  },
  {
    key: 'meeting_scribe',
    labelKey: 'agents.custom.meetingScribeTemplate',
    descriptionKey: 'agents.custom.meetingScribeTemplateHint'
  }
]

interface UnmetDependency {
  type: string
  ref: string
}

interface ImportEnvelope {
  data?: {
    agent?: ReportAgentConfig
    unmet_dependencies?: UnmetDependency[]
  }
  error?: { code?: string; message?: string }
}

/** 每类依赖去哪补齐。 */
function openDependencyFix(navigate: ReturnType<typeof useNavigate>, type: string): void {
  if (type === 'connector') {
    void navigate({ to: '/connectors', search: { item: 'external' } })
    return
  }
  const anchor = type === 'skill' ? AI_TAB_ANCHOR_IDS.skills : AI_TAB_ANCHOR_IDS.modelServices
  void navigate({ to: '/settings', search: { tab: 'ai', anchor } })
  scrollToAnchorWhenReady(anchor, AI_TAB_ANCHOR_IDS.gateway)
}

const FIXABLE_DEPENDENCY_TYPES = ['connector', 'skill', 'model'] as const

/** 导入后「未满足依赖」的提示：类型说人话，每类给一个去补齐的入口，可以关掉。 */
function UnmetDependencyNotice({
  items,
  onClose
}: {
  items: UnmetDependency[]
  onClose: () => void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const list = formatList(
    items.map((item) =>
      t('agents.custom.unmetDependencyItem', {
        type: enumLabel(t, 'agents.custom.dependencyType', item.type, { onUnknown: 'generic' }).text,
        ref: item.ref
      })
    ),
    i18n.language,
    'unit'
  )
  const types = FIXABLE_DEPENDENCY_TYPES.filter((type) => items.some((item) => item.type === type))
  return (
    <div className="flex items-start gap-1.5 text-aux leading-relaxed text-warn" data-team-import-notice>
      <div className="min-w-0 flex-1">
        <span data-team-import-notice-text>{t('agents.custom.unmetDependencies', { items: list })}</span>
        {types.length > 0 && (
          <span className="ml-1.5 inline-flex flex-wrap gap-x-2">
            {types.map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => openDependencyFix(navigate, type)}
                className="text-ink-fg-1 underline-offset-2 hover:underline"
              >
                {t(`agents.custom.dependencyFix.${type}`)}
              </button>
            ))}
          </span>
        )}
      </div>
      <HoverTip asChild text={t('common.close')}>
        <button
          type="button"
          aria-label={t('common.close')}
          onClick={onClose}
          className="shrink-0 rounded p-0.5 text-ink-fg-3 hover:text-ink-fg-1"
        >
          <X size={12} strokeWidth={2} aria-hidden />
        </button>
      </HoverTip>
    </div>
  )
}

export function TeamAgentImportEntries({
  /** 导入落地后的流转：选中新成员并落设置档（同新建）。 */
  onImported
}: {
  onImported: (agentId: string) => void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const agentPluginsEnabled = useAgentPluginsEnabled()
  const calendarOff = useCalendarTriggerState() === false
  const fileRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  // 后端每次导入都会新建一个，同一帧里的第二次点击要靠 ref 挡住。
  const inFlight = useRef(false)
  const [notice, setNotice] = useState<UnmetDependency[] | null>(null)

  async function importAgent(readBody: () => Promise<Record<string, unknown>>): Promise<void> {
    if (inFlight.current) return
    inFlight.current = true
    setCreating(true)
    try {
      const body = await readBody()
      const response = await fetch(`${resolveApiBaseUrl()}/report-agents/import`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })
      // 中间的代理出错时回的不是 JSON；不接住会被下面当成「文件不是有效 JSON」。
      const envelope = (await response.json().catch(() => ({}))) as ImportEnvelope
      const agent = envelope.data?.agent
      if (!response.ok || !agent)
        throw Object.assign(new Error(envelope.error?.message ?? response.statusText), {
          code: envelope.error?.code,
          httpStatus: response.status
        })
      await queryClient.invalidateQueries({ queryKey: qk.report.config() })
      const unmet = envelope.data?.unmet_dependencies ?? []
      setNotice(unmet.length ? unmet : null)
      toastSuccess(t('agents.custom.createdDisabled', { name: agent.title }))
      onImported(agent.id)
    } catch (error) {
      const { code } = error as { code?: string }
      toastFailure({
        title: t('agents.custom.importFailed'),
        error,
        t,
        detail:
          error instanceof SyntaxError || code === 'E_INVALID_ARG'
            ? t('agents.custom.importInvalidFile')
            : undefined
      })
    } finally {
      inFlight.current = false
      setCreating(false)
      // 选同一个文件两次也要触发 change。
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  if (!agentPluginsEnabled) return null

  const items: PopmenuItem[] = [
    {
      kind: 'action',
      id: 'import',
      icon: <FileUp size={14} strokeWidth={2} />,
      label: t('agents.custom.import'),
      description: t('agents.custom.importHint'),
      onSelect: () => fileRef.current?.click()
    },
    { kind: 'label', id: 'templates', label: t('agents.custom.templates') },
    ...TEMPLATES.map((template): PopmenuItem => {
      const blocked = template.needsCalendar === true && calendarOff
      return {
        kind: 'action',
        id: template.key,
        label: t(template.labelKey),
        description: t(blocked ? 'agents.custom.calendarRequired' : template.descriptionKey),
        disabled: blocked,
        onSelect: () => void importAgent(() => Promise.resolve({ template: template.key }))
      }
    })
  ]

  return (
    <div className="flex flex-col gap-1 px-2.5 pt-2" data-team-import>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file)
            void importAgent(async () => ({ payload: JSON.parse(await file.text()) as unknown }))
        }}
      />
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        // 用 aria-disabled 而不是 disabled：菜单关闭后焦点要还给它。
        aria-disabled={creating || undefined}
        data-team-import-menu
        className="inline-flex items-center gap-1 self-start text-meta text-ink-fg-2 transition-colors duration-fast hover:text-ink-fg aria-disabled:cursor-default aria-disabled:text-ink-fg-3"
        onClick={() => {
          if (!creating) setOpen((prev) => !prev)
        }}
      >
        {t(creating ? 'agents.custom.creating' : 'agents.custom.importMenu')}
        {!creating && <ChevronDown size={12} strokeWidth={2} />}
      </button>
      <Popmenu
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={t('agents.custom.importMenu')}
        items={items}
        triggerRef={triggerRef}
        align="start"
        portal
        width={320}
        maxHeight={420}
      />
      {notice !== null && <UnmetDependencyNotice items={notice} onClose={() => setNotice(null)} />}
    </div>
  )
}
