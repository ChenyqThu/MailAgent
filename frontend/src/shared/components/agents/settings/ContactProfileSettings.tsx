// P4a agent-config lane — 「联系人画像」配置页。
//
// 🔴 「每日运行时刻 0–23」并进排程编辑器的 **UI**（DailyHourSchedule，r7 §三 判据 1），
// 但写回格式一字不动：trigger_json 仍存 {fire_hour, daily_limit, use_kos} 字面字段
// （profile_config.py 行内热读这个形状），绝不写成 schedule envelope —— 那是改排程语义。
// 🔴 trigger_json 整列覆写不是 merge：三个字段任一被改过，
// 保存时三个一起原样写回，少发一个会把它抹成缺省。
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'

import type { ReportAgentConfig, ReportConfigPatch } from '@shared/api/types'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import { useEnabledModels } from '@shared/hooks/useLlmModels'
import { cn } from '@shared/lib/cn'
import { describeError } from '@shared/lib/describeError'
import type { StatefulButtonState } from '@shared/components/ui/stateful-button'

import { AgentIdentityHeader } from '../AgentAvatar'
import { useSetConfig } from '../hooks'
import { CONTACT_PROFILE_AGENT_ID } from '../shared'
import { Field } from '../drawers/Field'
import { ModelSelectItems } from '../drawers/ModelSelectItems'
import { BuiltinToolsNote, ReadonlyCard, SettingsScaffold } from './sections'
import { DailyHourSchedule, ModelGroup, NumberInput, SettingRow, SwitchCard } from './controls'
import { INPUT_STYLE } from './inputStyle'
import { useSettingsForm } from './settingsDraft'
import { useAgentEnabled } from './useAgentEnabled'
import { useFieldError } from './useFieldError'

const FOLLOW_GLOBAL_MODEL = '__follow_global__'
const FALLBACK_FOLLOW_GLOBAL = '__follow_global_fb__'
const FALLBACK_NONE = '__none__'

/** 排程缺省 —— 与 `profile_config.py::ContactProfileAgentConfig` 的 dataclass 默认同值。 */
const DEFAULT_FIRE_HOUR = 4
const DEFAULT_DAILY_LIMIT = 50
/** 🔴 缺字段默认 true（与后端同口径）：老行没这个键，读成 false 会把一个从没被关过的
 *  开关显示成「关着」。 */
const DEFAULT_USE_KOS = true

/** 从 trigger_json 读字面排程字段（读面是 union，就地做运行时形状检查）。 */
function readSchedule(cfg: ReportAgentConfig): {
  fireHour: number
  dailyLimit: number
  useKos: boolean
} {
  const raw = cfg.trigger as unknown as
    | { fire_hour?: unknown; daily_limit?: unknown; use_kos?: unknown }
    | null
    | undefined
  const hour = raw?.fire_hour
  const limit = raw?.daily_limit
  const kos = raw?.use_kos
  return {
    fireHour:
      typeof hour === 'number' && Number.isInteger(hour) && hour >= 0 && hour <= 23
        ? hour
        : DEFAULT_FIRE_HOUR,
    dailyLimit:
      typeof limit === 'number' && Number.isInteger(limit) && limit > 0
        ? limit
        : DEFAULT_DAILY_LIMIT,
    useKos: typeof kos === 'boolean' ? kos : DEFAULT_USE_KOS
  }
}

export function ContactProfileSettings({ cfg }: { cfg: ReportAgentConfig }): React.ReactElement {
  const { t } = useTranslation()
  const { save, isSaving } = useSetConfig()
  const { models: enabledModels } = useEnabledModels()
  const form = useSettingsForm(cfg.id, {
    model: cfg.model ?? '',
    fallbackModel:
      cfg.fallback_models == null
        ? FALLBACK_FOLLOW_GLOBAL
        : (cfg.fallback_models[0] ?? FALLBACK_NONE),
    // prompt_is_default 的行后端回填的是报告默认（对画像无意义）→ 回显空串。
    prompt: cfg.prompt_is_default ? '' : cfg.prompt,
    ...readSchedule(cfg),
    avatar: cfg.avatar ?? null
  })
  const { values, dirty } = form
  const enable = useAgentEnabled(cfg, form.isDirty)
  const fieldError = useFieldError<'fireHour' | 'dailyLimit'>()
  const [defaultOpen, setDefaultOpen] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [saveFailed, setSaveFailed] = useState(false)
  const [saveDone, setSaveDone] = useState(false)

  const defaultPrompt = (cfg.default_prompt ?? '').trim()
  const usingDefault = values.prompt.trim() === ''

  const busy = isSaving
  const saveState: StatefulButtonState = busy
    ? 'loading'
    : saveFailed
      ? 'error'
      : saveDone
        ? 'success'
        : 'idle'

  const onSave = async (): Promise<void> => {
    setSaveFailed(false)
    const { fireHour, dailyLimit, useKos } = values
    const scheduleDirty = dirty.fireHour || dirty.dailyLimit || dirty.useKos
    if (scheduleDirty) {
      if (!Number.isInteger(fireHour) || fireHour < 0 || fireHour > 23) {
        fieldError.show('fireHour', t('agents.contactProfile.errFireHour'))
        setSaveFailed(true)
        return
      }
      if (!Number.isInteger(dailyLimit) || dailyLimit < 1) {
        fieldError.show('dailyLimit', t('agents.contactProfile.errDailyLimit'))
        setSaveFailed(true)
        return
      }
    }
    fieldError.clear()
    setErr(null)
    const patch: ReportConfigPatch = {}
    if (dirty.model) patch.model = values.model
    if (dirty.fallbackModel) {
      patch.fallback_models =
        values.fallbackModel === FALLBACK_FOLLOW_GLOBAL
          ? null
          : values.fallbackModel === FALLBACK_NONE
            ? []
            : [values.fallbackModel]
    }
    // 未触碰且后端回填的是默认 → 回传 null（不把默认物化成自定义）。
    if (dirty.prompt) patch.prompt = values.prompt
    else if (!cfg.prompt_is_default) patch.prompt = cfg.prompt
    // 🔴 三个字段一起发：trigger_json 整列覆写，写回仍是字面 {fire_hour,…}，不是 envelope。
    if (scheduleDirty) {
      patch.trigger = { fire_hour: fireHour, daily_limit: dailyLimit, use_kos: useKos }
    }
    if (dirty.avatar) patch.avatar = values.avatar
    try {
      if (Object.keys(patch).length > 0) await save(CONTACT_PROFILE_AGENT_ID, patch)
      form.markSaved(values)
      setSaveDone(true)
      window.setTimeout(() => setSaveDone(false), 1600)
    } catch (e: unknown) {
      setErr(t('agentSettings.saveFailed', { reason: describeError(e, t).message }))
      setSaveFailed(true)
    }
  }

  return (
    <SettingsScaffold
      title={cfg.title}
      subtitle={t('agentSettings.role.builtin')}
      error={err}
      enable={enable}
      save={{ state: saveState, onSave: () => void onSave(), disabled: busy }}
      draft={form}
      sections={{
        identity: (
          <Field label={t('agents.avatar.label')} hint={t('agents.avatar.hint')}>
            <AgentIdentityHeader
              agentId={CONTACT_PROFILE_AGENT_ID}
              value={values.avatar}
              onChange={(avatar) => form.set({ avatar })}
              name={cfg.title}
            />
          </Field>
        ),
        instructions: (
          <Field
            label={t('agents.contactProfile.promptAppend')}
            hint={t('agents.contactProfile.promptAppendHint')}
          >
            {defaultPrompt !== '' ? (
              <div className="mb-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDefaultOpen((prev) => !prev)}
                  aria-expanded={defaultOpen}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--r-ctl)] px-2 py-1 text-aux text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-ink-fg"
                >
                  <ChevronDown
                    size={12}
                    aria-hidden
                    className={cn(
                      'transition-transform duration-fast ease-standard',
                      defaultOpen && 'rotate-180'
                    )}
                  />
                  {t('agents.contactProfile.promptDefaultToggle')}
                </button>
                <span aria-hidden className="flex-1" />
                <span
                  className={cn(
                    'shrink-0 rounded-full px-2 py-0.5 text-micro',
                    usingDefault ? 'bg-ok/[0.12] text-ok' : 'bg-ai/[0.12] text-ai'
                  )}
                >
                  {t(
                    usingDefault
                      ? 'contacts.agent.prompt.usingDefault'
                      : 'contacts.agent.prompt.customized'
                  )}
                </span>
              </div>
            ) : null}
            {defaultOpen && defaultPrompt !== '' ? (
              <ReadonlyCard title={t('agents.contactProfile.promptDefaultToggle')}>
                <pre className="scrollbar-thin m-0 max-h-[260px] overflow-auto whitespace-pre-wrap font-mono text-micro leading-[1.7] text-ink-fg-2">
                  {defaultPrompt}
                </pre>
              </ReadonlyCard>
            ) : null}
            <textarea
              value={values.prompt}
              placeholder={t('agents.contactProfile.promptAppendPlaceholder')}
              onChange={(e) => form.set({ prompt: e.target.value })}
              rows={7}
              className="scrollbar-thin"
              style={{
                ...INPUT_STYLE,
                resize: 'vertical',
                lineHeight: 1.6,
                fontSize: 13,
                marginTop: defaultPrompt !== '' ? 8 : 0
              }}
            />
            <div
              style={{
                fontSize: 11.5,
                color: 'rgb(var(--ink-fg-3))',
                marginTop: 6,
                lineHeight: 1.5
              }}
            >
              {t('agents.contactProfile.promptAppendNote')}
            </div>
          </Field>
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
                    {t('agents.contactProfile.modelFollowGlobal')}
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
                    {t('agents.contactProfile.fallbackFollowGlobal')}
                  </SelectItem>
                  <SelectItem value={FALLBACK_NONE}>
                    {t('agents.contactProfile.fallbackNone')}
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
        when: (
          <Field
            {...fieldError.props('fireHour')}
            label={t('agents.contactProfile.schedule')}
            hint={t('agents.contactProfile.scheduleHint')}
          >
            <DailyHourSchedule
              hour={values.fireHour}
              onHourChange={(fireHour) => form.set({ fireHour })}
            />
          </Field>
        ),
        capabilities: <BuiltinToolsNote />,
        specific: (
          <>
            <SettingRow
              {...fieldError.props('dailyLimit')}
              label={t('agents.contactProfile.dailyCap')}
            >
              <NumberInput
                label={t('agents.contactProfile.dailyCap')}
                min={1}
                value={values.dailyLimit}
                onChange={(dailyLimit) => {
                  form.set({ dailyLimit })
                  fieldError.clear()
                }}
              />
            </SettingRow>
            <SwitchCard
              label={t('agents.contactProfile.useKos')}
              hint={t('agents.contactProfile.useKosHint')}
              on={values.useKos}
              onChange={(useKos) => form.set({ useKos })}
            />
          </>
        )
      }}
    />
  )
}
