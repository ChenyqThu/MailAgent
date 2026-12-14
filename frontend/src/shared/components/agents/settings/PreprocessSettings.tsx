// P4a agent-config lane — 「AI 邮件预处理」配置页。保存语义逐字段：
// 双源写 —— 启用 → env LLM_AGENT_ENABLED + 重启横幅；
// 模型 / fallback / 上下文源 / 标已读 / 文档勾选 → report_agent 行 PATCH 保存即生效；
// 分类 prompt → .md 文件热加载；全部 dirty 追踪，未触碰的字段永不写）。
//
// 布局差异（r7 §三）：模型 + Fallback 并成「主力 / 失败时回退」一组（判据 1）；
// 身份文档内容改只读卡指路（判据 2，原内联 StandingDocsSection 移除 —— 单一可写面
// 在 设置 → AI，主 Agent 页也还内联着同一个编辑器）；启用开关上页头（判据 3）。
// 没有「什么时候动」区：它跟着收信自动跑，没有可配的触发（design §8.2）。
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'

import type { ReportAgentConfig } from '@shared/api/types'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import { useEnabledModels } from '@shared/hooks/useLlmModels'
import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { applyEnvPatch, useEnvStore } from '@shared/state/env'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'
import { envErrorDetail, settleEnvWrite } from '@shared/components/settings/parts/envWrite'
import type { StatefulButtonState } from '@shared/components/ui/stateful-button'

import { AgentIdentityHeader } from '../AgentAvatar'
import { TechnicalDetails } from '../TechnicalDetails'
import { useSetConfig } from '../hooks'
import { EMAIL_PREPROCESS_AGENT_ID, IS_WEB, PREPROCESS_DOCS, envFlagOn } from '../shared'
import { Field } from '../drawers/Field'
import { ModelSelectItems } from '../drawers/ModelSelectItems'
import { BuiltinToolsNote, ReadonlyCard, SettingsScaffold } from './sections'
import { ChoiceChip, ModelGroup, SwitchCard } from './controls'
import { INPUT_STYLE } from './inputStyle'
import { useSettingsForm } from './settingsDraft'

/** 模型下拉「跟随全局默认」哨兵（radix SelectItem 禁空串 value）。 */
const FOLLOW_GLOBAL_MODEL = '__follow_global__'
/** fallback 下拉「跟随全局」哨兵（行级列 NULL）。 */
const FALLBACK_FOLLOW_GLOBAL = '__follow_global_fb__'
/** fallback 下拉「不设」哨兵（行级列 '[]'）。 */
const FALLBACK_NONE = '__none__'

// 参考上下文源二选一（运行时权威 = report_agent.context_source 行值，保存即生效）。
const CONTEXT_SOURCES = ['standing_docs', 'notion_context'] as const
type ContextSource = (typeof CONTEXT_SOURCES)[number]

/** 行值 → 生效源（同后端 _resolve_context_source：显式合法值行权威；NULL/野值按
 *  LLM_CONTEXT_PAGE_ID 有无继承）。 */
function deriveContextSource(rawSource: string | null, rawPageId: string | null): ContextSource {
  const s = (rawSource ?? '').trim().toLowerCase()
  if (s === 'notion_context' || s === 'standing_docs') return s
  return (rawPageId ?? '').trim().length > 0 ? 'notion_context' : 'standing_docs'
}

/** 两份分类 prompt 文件，来自 mailApi.prompts.read。 */
type PromptFiles = Record<'inbox' | 'sent', { content: string; path: string }>

export function PreprocessSettings({ cfg }: { cfg: ReportAgentConfig }): React.ReactElement {
  const { t } = useTranslation()
  const { save, isSaving } = useSetConfig()
  const api = useMailApi()
  const qc = useQueryClient()
  const navigate = useNavigate()

  const [envSaving, setEnvSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const [saveDone, setSaveDone] = useState(false)
  const [promptTab, setPromptTab] = useState<'inbox' | 'sent'>('inbox')
  const { models: enabledModels } = useEnabledModels()

  const envReady = useEnvStore((s) => s.state.status === 'ready')
  const envEnabledRaw = useEnvStore((s) =>
    s.state.status === 'ready' ? (s.state.snapshot.values['LLM_AGENT_ENABLED'] ?? '') : null
  )
  const envModelRaw = useEnvStore((s) =>
    s.state.status === 'ready' ? (s.state.snapshot.values['LLM_MODEL'] ?? '') : null
  )
  const envFallbackRaw = useEnvStore((s) =>
    s.state.status === 'ready' ? (s.state.snapshot.values['LLM_FALLBACK_MODELS'] ?? '') : null
  )
  const envContextPageIdRaw = useEnvStore((s) =>
    s.state.status === 'ready' ? (s.state.snapshot.values['LLM_CONTEXT_PAGE_ID'] ?? '') : null
  )

  // 分类提示词：与运行时 PromptLoader 读同两份文件。窗口切回来不重读，免得覆盖正在看的内容。
  const promptsQ = useQuery({
    queryKey: qk.agent.preprocessPrompts(),
    queryFn: async (): Promise<PromptFiles> => {
      const [inbox, sent] = await Promise.all([api.prompts.read('inbox'), api.prompts.read('sent')])
      return { inbox, sent }
    },
    refetchOnWindowFocus: false
  })
  const loadedPrompts = promptsQ.data ?? null
  // env 和 prompt 文件还没加载到时是 undefined。
  const form = useSettingsForm(cfg.id, {
    enabled: envEnabledRaw === null ? undefined : envFlagOn(envEnabledRaw),
    model: cfg.model ?? '',
    fallbackModel:
      cfg.fallback_models == null
        ? FALLBACK_FOLLOW_GLOBAL
        : (cfg.fallback_models[0] ?? FALLBACK_NONE),
    markReadAfterProcessing: cfg.mark_read_after_processing ?? true,
    avatar: cfg.avatar ?? null,
    contextDocs: cfg.context_docs ?? [],
    contextSource: deriveContextSource(cfg.context_source ?? null, envContextPageIdRaw),
    contextPageId: envContextPageIdRaw ?? undefined,
    inbox: loadedPrompts?.inbox.content,
    sent: loadedPrompts?.sent.content
  })
  const { values, dirty } = form
  const { enabled = false, contextPageId = '', contextSource, contextDocs } = values

  const busy = isSaving || envSaving
  const saveState: StatefulButtonState = busy
    ? 'loading'
    : saveFailed
      ? 'error'
      : saveDone
        ? 'success'
        : 'idle'

  const onSave = async (): Promise<void> => {
    setSaveFailed(false)
    // 1) env 写：仅 env 已就绪、非 web、且字段 dirty 时写（未触碰的字段永不写回 .env）。
    if (envReady && !IS_WEB) {
      const st = useEnvStore.getState().state
      const vals = st.status === 'ready' ? st.snapshot.values : {}
      const envPatch: Record<string, string> = {}
      const nextEnabled = enabled ? 'true' : 'false'
      if (dirty.enabled && nextEnabled !== (vals['LLM_AGENT_ENABLED'] ?? '')) {
        envPatch['LLM_AGENT_ENABLED'] = nextEnabled
      }
      if (dirty.contextPageId && contextPageId !== (vals['LLM_CONTEXT_PAGE_ID'] ?? '')) {
        envPatch['LLM_CONTEXT_PAGE_ID'] = contextPageId
      }
      if (Object.keys(envPatch).length > 0) {
        setEnvSaving(true)
        try {
          settleEnvWrite(await applyEnvPatch(envPatch))
        } catch (error) {
          toastFailure({
            title: t('agents.preprocess.envSaveError'),
            error,
            t,
            detail: envErrorDetail(error, t)
          })
          setSaveFailed(true)
          return
        } finally {
          setEnvSaving(false)
        }
      }
      form.markSaved({ enabled, contextPageId })
    }
    // 2) 分类 prompt 写：仅 dirty 的 slot 写回 .md（PromptLoader mtime 热加载，保存即生效）。
    let wrotePrompt = false
    for (const slot of ['inbox', 'sent'] as const) {
      const content = values[slot]
      if (!dirty[slot] || content === undefined) continue
      try {
        const r = await api.prompts.write(slot, content)
        if (!r.ok) throw Object.assign(new Error(r.message), { code: r.code })
      } catch (error) {
        toastFailure({ title: t('agents.preprocess.promptSaveError'), error, t })
        setSaveFailed(true)
        return
      }
      // 缓存跟着改：否则下次进来先拿到旧内容，会被当成「别处改过」。
      qc.setQueryData<PromptFiles>(qk.agent.preprocessPrompts(), (prev) =>
        prev ? { ...prev, [slot]: { ...prev[slot], content } } : prev
      )
      form.markSaved({ [slot]: content })
      wrotePrompt = true
    }
    if (wrotePrompt) toastSuccess(t('agents.preprocess.promptSaved'))
    // 3) row 保存（模型 / fallback / 上下文源 / 头像按 dirty；文档勾选 + 标已读恒发）。
    try {
      await save(EMAIL_PREPROCESS_AGENT_ID, {
        ...(dirty.model ? { model: values.model } : {}),
        ...(dirty.fallbackModel
          ? {
              fallback_models:
                values.fallbackModel === FALLBACK_FOLLOW_GLOBAL
                  ? null
                  : values.fallbackModel === FALLBACK_NONE
                    ? []
                    : [values.fallbackModel]
            }
          : {}),
        ...(dirty.contextSource ? { context_source: contextSource } : {}),
        ...(dirty.avatar ? { avatar: values.avatar } : {}),
        context_docs: contextDocs,
        mark_read_after_processing: values.markReadAfterProcessing
      })
      form.markSaved({
        model: values.model,
        fallbackModel: values.fallbackModel,
        markReadAfterProcessing: values.markReadAfterProcessing,
        avatar: values.avatar,
        contextDocs,
        contextSource
      })
      setSaveDone(true)
      window.setTimeout(() => setSaveDone(false), 1600)
    } catch (e: unknown) {
      toastFailure({ title: t('agents.preprocess.rowSaveError'), error: e, t })
      setSaveFailed(true)
    }
  }

  return (
    <SettingsScaffold
      title={cfg.title}
      subtitle={t('agentSettings.role.builtin')}
      banner={
        IS_WEB ? (
          <div
            style={{
              fontSize: 12.5,
              color: 'rgb(var(--ink-fg-2))',
              padding: '10px 12px',
              borderRadius: 9,
              background: 'rgb(var(--ink-1) / 0.5)',
              border: '1px solid rgb(var(--ink-border-soft))'
            }}
          >
            {t('agents.preprocess.webReadOnly')}
          </div>
        ) : undefined
      }
      enable={{
        on: enabled,
        onChange: (v) => form.set({ enabled: v }),
        disabled: !envReady || IS_WEB,
        onSave: true
      }}
      save={{ state: saveState, onSave: () => void onSave(), disabled: busy }}
      draft={form}
      sections={{
        identity: (
          <Field label={t('agents.avatar.label')} hint={t('agents.avatar.hint')}>
            <AgentIdentityHeader
              agentId={EMAIL_PREPROCESS_AGENT_ID}
              value={values.avatar}
              onChange={(avatar) => form.set({ avatar })}
              name={cfg.title}
            />
          </Field>
        ),
        instructions: (
          <>
            <Field
              label={t('agents.preprocess.promptView')}
              hint={t('agents.preprocess.promptViewHint')}
            >
              <div className="flex items-center" style={{ gap: 8, marginBottom: 8 }}>
                {(['inbox', 'sent'] as const).map((tab) => (
                  <ChoiceChip key={tab} on={promptTab === tab} onClick={() => setPromptTab(tab)}>
                    {t(`agents.preprocess.promptTab.${tab}`)}
                  </ChoiceChip>
                ))}
              </div>
              {promptsQ.isPending ? (
                <div role="status" style={{ ...INPUT_STYLE, color: 'rgb(var(--ink-fg-3))' }}>
                  {t('agents.preprocess.promptLoading')}
                </div>
              ) : loadedPrompts === null ? (
                <QueryErrorState
                  title={t('agents.preprocess.promptLoadError')}
                  error={promptsQ.error}
                  retrying={promptsQ.isFetching}
                  onRetry={() => void promptsQ.refetch()}
                />
              ) : (
                <>
                  <textarea
                    value={values[promptTab] ?? ''}
                    onChange={(e) => form.set({ [promptTab]: e.target.value })}
                    spellCheck={false}
                    placeholder={t('agents.preprocess.promptEmpty')}
                    className="scrollbar-thin"
                    style={{
                      ...INPUT_STYLE,
                      fontFamily: 'var(--font-mono, monospace)',
                      fontSize: 12,
                      lineHeight: 1.6,
                      minHeight: 220,
                      resize: 'vertical'
                    }}
                  />
                  {loadedPrompts[promptTab].path && (
                    <div
                      style={{
                        fontSize: 11,
                        color: 'rgb(var(--ink-fg-3))',
                        marginTop: 6,
                        wordBreak: 'break-all'
                      }}
                    >
                      {loadedPrompts[promptTab].path}
                    </div>
                  )}
                </>
              )}
            </Field>
            <Field
              label={t('agents.preprocess.contextSource')}
              hint={t('agents.preprocess.contextSourceHint')}
            >
              <div
                className="flex items-center"
                style={{
                  gap: 8,
                  flexWrap: 'wrap',
                  ...(busy ? { opacity: 0.5, pointerEvents: 'none' as const } : null)
                }}
              >
                {CONTEXT_SOURCES.map((src) => (
                  <ChoiceChip
                    key={src}
                    on={contextSource === src}
                    onClick={() => form.set({ contextSource: src })}
                  >
                    {t(`agents.preprocess.contextSourceOption.${src}`)}
                  </ChoiceChip>
                ))}
              </div>
              {contextSource === 'notion_context' && (
                <div style={{ marginTop: 12 }}>
                  <div
                    style={{
                      fontSize: 12.5,
                      fontWeight: 500,
                      color: 'rgb(var(--ink-fg-2))',
                      marginBottom: 6
                    }}
                  >
                    {t('agents.preprocess.contextPageId')}
                  </div>
                  <input
                    type="text"
                    value={contextPageId}
                    onChange={(e) => form.set({ contextPageId: e.target.value })}
                    disabled={!envReady || IS_WEB}
                    placeholder={t('agents.preprocess.contextPageIdPlaceholder')}
                    spellCheck={false}
                    style={{ ...INPUT_STYLE, ...(!envReady || IS_WEB ? { opacity: 0.5 } : null) }}
                  />
                  <div
                    style={{
                      fontSize: 11.5,
                      color: 'rgb(var(--ink-fg-3))',
                      marginTop: 6,
                      lineHeight: 1.5
                    }}
                  >
                    {t('agents.preprocess.contextPageIdHint')}
                  </div>
                  <TechnicalDetails
                    raw={t('agents.preprocess.contextPageIdTechnical')}
                    className="mt-1"
                  />
                </div>
              )}
            </Field>
            <Field
              label={t('agents.preprocess.contextDocs')}
              hint={t('agents.preprocess.contextDocsHint')}
            >
              <div
                className="flex items-center"
                style={{
                  gap: 8,
                  flexWrap: 'wrap',
                  ...(contextSource === 'notion_context'
                    ? { opacity: 0.45, pointerEvents: 'none' as const }
                    : null)
                }}
              >
                {PREPROCESS_DOCS.map((doc) => (
                  <ChoiceChip
                    key={doc}
                    on={contextDocs.includes(doc)}
                    onClick={() =>
                      form.set((current) => ({
                        contextDocs: current.contextDocs.includes(doc)
                          ? current.contextDocs.filter((x) => x !== doc)
                          : [...current.contextDocs, doc]
                      }))
                    }
                  >
                    {t(`agents.preprocess.doc.${doc}`)}
                  </ChoiceChip>
                ))}
              </div>
              <div
                style={{
                  fontSize: 11.5,
                  color: 'rgb(var(--ink-fg-3))',
                  marginTop: 7,
                  lineHeight: 1.5
                }}
              >
                {contextSource === 'notion_context'
                  ? t('agents.preprocess.contextDocsInactiveNote')
                  : t('agents.preprocess.contextDocsNote')}
              </div>
            </Field>
            <ReadonlyCard title={t('agentSettings.docs.injected')}>
              {t('agentSettings.docs.sameSource')}
            </ReadonlyCard>
          </>
        ),
        model: (
          <ModelGroup
            primary={
              <Select
                value={values.model || FOLLOW_GLOBAL_MODEL}
                onValueChange={(v) => form.set({ model: v === FOLLOW_GLOBAL_MODEL ? '' : v })}
                disabled={busy}
              >
                <SelectTrigger aria-label={t('agentSettings.model.primary')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="z-[70]">
                  <SelectItem value={FOLLOW_GLOBAL_MODEL}>
                    {/* 读不到全局模型（网页版、配置还在加载、没设）时不猜名字。 */}
                    {envModelRaw
                      ? t('agents.preprocess.modelFollowGlobal', { model: envModelRaw })
                      : t('agents.preprocess.modelFollowGlobalUnnamed')}
                  </SelectItem>
                  <ModelSelectItems models={enabledModels} current={values.model || null} />
                </SelectContent>
              </Select>
            }
            fallback={
              <Select
                value={values.fallbackModel}
                onValueChange={(fallbackModel) => form.set({ fallbackModel })}
                disabled={busy}
              >
                <SelectTrigger aria-label={t('agentSettings.model.fallback')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="z-[70]">
                  <SelectItem value={FALLBACK_FOLLOW_GLOBAL}>
                    {t('agents.preprocess.fallbackFollowGlobal', {
                      model: envFallbackRaw || t('agents.preprocess.fallbackGlobalUnset')
                    })}
                  </SelectItem>
                  <SelectItem value={FALLBACK_NONE}>
                    {t('agents.preprocess.fallbackNone')}
                  </SelectItem>
                  <ModelSelectItems
                    models={enabledModels}
                    current={
                      values.fallbackModel !== FALLBACK_FOLLOW_GLOBAL &&
                      values.fallbackModel !== FALLBACK_NONE
                        ? values.fallbackModel
                        : null
                    }
                  />
                </SelectContent>
              </Select>
            }
          />
        ),
        capabilities: <BuiltinToolsNote />,
        specific: (
          <>
            <SwitchCard
              label={t('agents.preprocess.markReadAfterProcessing')}
              hint={t('agents.preprocess.markReadAfterProcessingHint')}
              on={values.markReadAfterProcessing}
              onChange={(on) => form.set({ markReadAfterProcessing: on })}
            />
            {/* 预处理没有 per-run 记录（per-邮件的 llm_processing 聚合在 LLM 仪表盘），
                这条入口不属于「运行记录」搬迁范围，保留。 */}
            <button
              type="button"
              className="btn-ghost"
              style={{ fontFamily: 'inherit', alignSelf: 'flex-start' }}
              onClick={() => void navigate({ to: '/admin/llm' })}
            >
              {t('agents.preprocess.viewStats')}
            </button>
          </>
        )
      }}
    />
  )
}
