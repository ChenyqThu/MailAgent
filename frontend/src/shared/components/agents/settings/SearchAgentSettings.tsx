// P4a agent-config lane — 搜索 Agent 配置页（编辑既有行）。保存 / 删除语义：prompt 默认态
// 回传 / 头像未触碰不发 / 删除 8 秒内可撤销。
// ⚠️ 本页没有「新建搜索 Agent」—— 旧卡片网格时期的创建态
// （`setSearchDrawer({ mode: 'create' })`）在退役前的 AgentsTab 里就已经零调用点，
// 用 `git show HEAD:frontend/src/shared/components/agents/AgentsTab.tsx` 可复核；
// 不是本批弄丢的。删掉播种那行之后没有回头路这件事是**预存缺口**，要补得先决定新建入口放哪。
// 唯一一个内置里能删的成员 —— 能力区是真实的多选工具，不渲染「写死」一句话。
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { ReportAgentConfig, ReportConfigPatch } from '@shared/api/types'
import { DEFAULT_SEARCH_AGENT_PROMPT } from '@shared/assistant/searchAgentClient'
import { Select, SelectContent, SelectTrigger, SelectValue } from '@shared/components/ui/select'
import { useEnabledModels } from '@shared/hooks/useLlmModels'
import type { StatefulButtonState } from '@shared/components/ui/stateful-button'

import { AgentIdentityHeader } from '../AgentAvatar'
import { useSetConfig } from '../hooks'
import { useAgentsNavigation } from '../navigation'
import { useDeferredDeleteAgent } from '../useDeferredDeleteAgent'
import { Field } from '../drawers/Field'
import { ModelSelectItems } from '../drawers/ModelSelectItems'
import { SettingsScaffold } from './sections'
import { CheckGroup, DeleteRow, ModelRows } from './controls'
import { MODEL_SELECT_CLASS, TEXTAREA_CLASS } from './fieldClass'
import { useSettingsForm } from './settingsDraft'

const SEARCH_TOOLS = ['email_search_fulltext'] as const

export function SearchAgentSettings({ cfg }: { cfg: ReportAgentConfig }): React.ReactElement {
  const { t } = useTranslation()
  const { save, isSaving } = useSetConfig()
  const deleteAgent = useDeferredDeleteAgent()
  const { models: enabledModels } = useEnabledModels()

  const form = useSettingsForm(cfg.id, {
    title: cfg.title,
    avatar: cfg.avatar ?? null,
    // prompt_is_default 的行后端返回空串 → 回显内置默认供查看/覆写；已自定义则回显自定义。
    prompt: cfg.prompt_is_default ? DEFAULT_SEARCH_AGENT_PROMPT : cfg.prompt,
    model: cfg.model || '',
    tools: cfg.tools_json?.length ? cfg.tools_json : [...SEARCH_TOOLS]
  })
  const { values, dirty } = form
  const [errKey, setErrKey] = useState<string | null>(null)
  const [saveFailed, setSaveFailed] = useState(false)
  const [saveDone, setSaveDone] = useState(false)

  const saveState: StatefulButtonState = isSaving
    ? 'loading'
    : saveFailed
      ? 'error'
      : saveDone
        ? 'success'
        : 'idle'

  const onSave = (): void => {
    setErrKey(null)
    setSaveFailed(false)
    const patch: ReportConfigPatch = {
      title: values.title.trim() || cfg.title,
      // prompt 未改且仍是默认态 → null 保持「用默认」；改过 → 文本。
      prompt: dirty.prompt ? values.prompt : cfg.prompt_is_default ? null : cfg.prompt,
      model: values.model,
      tools: values.tools
    }
    if (dirty.avatar) patch.avatar = values.avatar
    void save(cfg.id, patch)
      .then(() => {
        form.markSaved(values)
        setSaveDone(true)
        window.setTimeout(() => setSaveDone(false), 1600)
      })
      .catch((e: unknown) => {
        console.warn('search agent save failed', e)
        setErrKey('errGeneric')
        setSaveFailed(true)
      })
  }

  return (
    <SettingsScaffold
      title={values.title || cfg.title}
      subtitle={t('agentSettings.role.builtin')}
      error={errKey && t(`agents.search.${errKey}`)}
      save={{ state: saveState, onSave, disabled: isSaving }}
      draft={form}
      sections={{
        identity: (
          <AgentIdentityHeader
            agentId={cfg.id}
            value={values.avatar}
            onChange={(avatar) => form.set({ avatar })}
            name={values.title}
            onNameChange={(title) => form.set({ title })}
            namePlaceholder={t('agents.search.titlePlaceholder')}
          />
        ),
        instructions: (
          <Field label={t('agents.search.promptLabel')} hint={t('agents.search.promptHint')}>
            <textarea
              value={values.prompt}
              placeholder={t('agents.search.promptPlaceholder')}
              onChange={(e) => form.set({ prompt: e.target.value })}
              rows={9}
              className={TEXTAREA_CLASS}
            />
          </Field>
        ),
        model: (
          <ModelRows
            primary={
              <Select
                value={values.model || undefined}
                onValueChange={(model) => form.set({ model })}
              >
                <SelectTrigger aria-label={t('agents.config.model')} className={MODEL_SELECT_CLASS}>
                  <SelectValue placeholder={t('agents.config.model')} />
                </SelectTrigger>
                <SelectContent className="z-[70]">
                  <ModelSelectItems models={enabledModels} current={values.model || null} />
                </SelectContent>
              </Select>
            }
          />
        ),
        capabilities: (
          <Field label={t('agents.search.tools')} hint={t('agents.search.toolsHint')}>
            <CheckGroup
              label={t('agents.search.tools')}
              options={SEARCH_TOOLS.map((tool) => ({
                value: tool as string,
                label: t(`agents.search.tool.${tool}`)
              }))}
              selected={values.tools}
              onChange={(tools) => form.set({ tools })}
            />
          </Field>
        ),
        danger: (
          <DeleteRow
            consequence={t('agents.search.deleteConsequence')}
            label={t('agents.search.delete')}
            onDelete={() =>
              deleteAgent(cfg, {
                onUndo: () => useAgentsNavigation.getState().openConfig(cfg.id)
              })
            }
          />
        )
      }}
    />
  )
}
