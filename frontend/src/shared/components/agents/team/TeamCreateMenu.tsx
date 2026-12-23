// 团队列表标题栏的「＋」：新建、导入、用模板创建；「邮件搜索」被删掉时可以加回来。
//
// 导入和模板同一条链路：POST /report-agents/import，body 两形态
//   • { payload: <导出的 JSON> } —— 与设置页「导出配置」的 agent-*.json 互为逆操作
//   • { template: 'meeting_prep' | … } —— 后端 agent_templates 里的模板（见下方 TEMPLATES）
// （不是 SkillDraftsSection 那条 zip → importAgentPlugin 的技能包链，两者不同。）
// 落地恒 enabled=false 由后端保证（Agent Plugins 1.0 契约），前端不额外置位，只在提示里说明。
//
// 🔴 「缺东西」的提示由列表拿着显示，不放在新建表单里：导入成功要跳去新成员的设置档，
//    新建表单随之卸载，提示挂在会被卸载的节点上等于没有。

import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'

import type { ReportAgentConfig } from '@shared/api/types'
import { PlusIcon, X } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import {
  AI_TAB_ANCHOR_IDS,
  scrollToAnchorWhenReady
} from '@shared/components/settings/aiTabAnchors'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { formatList } from '@shared/lib/formatList'
import { resolveApiBaseUrl } from '@shared/hooks/useLlmModels'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

import { useAgentPluginsEnabled, useCalendarTriggerState, useCreateAgent } from '../hooks'
import { CREATE_DRAFT_KEY, useHasUnsaved } from '../settings/settingsDraft'

/**
 * 出厂预设模板（0901）—— 与后端 src/agents/agent_templates.py 的 key 一一对应。
 * 新装机器没有任何 custom agent，这几项是「一键有队友」的入口。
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

/** 后端播种「邮件搜索」时用的 id；加回来沿用它，头像和引用都不变。 */
const SEARCH_AGENT_ID = 'email_search_agent'

export interface UnmetDependency {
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
export function UnmetDependencyNotice({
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
        type: enumLabel(t, 'agents.custom.dependencyType', item.type, { onUnknown: 'generic' })
          .text,
        ref: item.ref
      })
    ),
    i18n.language,
    'unit'
  )
  const types = FIXABLE_DEPENDENCY_TYPES.filter((type) => items.some((item) => item.type === type))
  return (
    <div
      className="flex items-start gap-1.5 px-4 py-2.5 text-aux text-warn"
      data-team-import-notice
    >
      <div className="min-w-0 flex-1">
        <span data-team-import-notice-text>
          {t('agents.custom.unmetDependencies', { items: list })}
        </span>
        {types.length > 0 && (
          <span className="mt-0.5 flex flex-wrap gap-x-2">
            {types.map((type) => (
              <Button
                key={type}
                type="button"
                variant="link"
                onClick={() => openDependencyFix(navigate, type)}
                className="h-auto px-0 py-0 text-aux text-ink-fg-1"
              >
                {t(`agents.custom.dependencyFix.${type}`)}
              </Button>
            ))}
          </span>
        )}
      </div>
      <HoverTip asChild text={t('common.close')}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t('common.close')}
          onClick={onClose}
          className="w-7 shrink-0 px-0 text-ink-fg-2"
        >
          <X aria-hidden />
        </Button>
      </HoverTip>
    </div>
  )
}

export function TeamCreateMenu({
  searchMissing = false,
  onCreate,
  onImported,
  onUnmet
}: {
  /** 内置的「邮件搜索」已被删掉。 */
  searchMissing?: boolean
  onCreate: () => void
  /** 导入落地后的流转：选中新成员并落设置档（同新建）。 */
  onImported: (agentId: string) => void
  /** 刚导入的成员还缺哪些东西；不缺是 null。 */
  onUnmet: (items: UnmetDependency[] | null) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const agentPluginsEnabled = useAgentPluginsEnabled()
  const { create } = useCreateAgent()
  const hasMenu = agentPluginsEnabled || searchMissing
  const calendarOff = useCalendarTriggerState() === false
  const fileRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  // 后端每次导入都会新建一个，同一帧里的第二次点击要靠 ref 挡住。
  const inFlight = useRef(false)
  const hasDraft = useHasUnsaved(CREATE_DRAFT_KEY)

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
      onUnmet(unmet.length ? unmet : null)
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

  async function restoreSearch(): Promise<void> {
    if (inFlight.current) return
    inFlight.current = true
    setCreating(true)
    try {
      // 提示词、模型和工具不传，后端按默认处理。
      const agent = await create({
        id: SEARCH_AGENT_ID,
        type: 'search',
        title: t('agents.search.defaultTitle'),
        enabled: true
      })
      await queryClient.invalidateQueries({ queryKey: qk.report.config() })
      onImported(agent.id)
    } catch (error) {
      toastFailure({ title: t('agents.custom.importFailed'), error, t })
    } finally {
      inFlight.current = false
      setCreating(false)
    }
  }

  const pluginItems: PopmenuItem[] = [
    {
      kind: 'action',
      id: 'import',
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
  const items: PopmenuItem[] = [
    {
      kind: 'action',
      id: 'new',
      label: t('team.list.newAgent'),
      description: hasDraft ? t('team.list.newAgentDraft') : undefined,
      onSelect: onCreate
    },
    ...(searchMissing
      ? [
          {
            kind: 'action',
            id: 'search',
            label: t('agents.search.newAgent'),
            description: t('agents.search.newAgentHint'),
            onSelect: () => void restoreSearch()
          } satisfies PopmenuItem
        ]
      : []),
    ...(agentPluginsEnabled ? pluginItems : [])
  ]
  const label = t(creating ? 'agents.custom.creating' : 'team.list.newAgent')

  return (
    <>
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
      <HoverTip asChild side="bottom" text={label}>
        <Button
          ref={triggerRef}
          type="button"
          variant="ghost"
          size="sm"
          pending={creating}
          aria-label={label}
          {...(hasMenu && { 'aria-haspopup': 'menu', 'aria-expanded': open })}
          // 只剩「新建」一项时，不必再过一层菜单。
          onClick={() => (hasMenu ? setOpen((prev) => !prev) : onCreate())}
          data-team-create-menu
          className={cn('relative w-7 shrink-0 px-0 text-ink-fg-2', open && 'bg-ink-3 text-ink-fg')}
        >
          <PlusIcon />
          {hasDraft && !creating && (
            <span
              aria-hidden
              className="absolute right-[3px] top-[3px] size-1.5 rounded-full bg-ink-fg-3"
              data-create-draft
            />
          )}
        </Button>
      </HoverTip>
      <Popmenu
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={t('team.list.newAgent')}
        items={items}
        triggerRef={triggerRef}
        align="end"
        portal
        width={300}
        maxHeight={460}
      />
    </>
  )
}
