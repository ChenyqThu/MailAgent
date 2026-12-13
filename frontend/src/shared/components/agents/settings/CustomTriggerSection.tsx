// 自定义 Agent「什么时候动」区：触发条件列表、三档切换（不定时 / 按时间 / 按事件）和编辑器。
// 状态和规则都在 customTriggerForm.ts，这里只负责展示。
import { useTranslation } from 'react-i18next'

import type { CustomAgentTriggerV2Entry } from '@shared/api/types'
import { useLiveBox } from '@shared/hooks/liveBox'
import { runUndoable } from '@shared/lib/deferredCommit'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import { cn } from '@shared/lib/cn'

import { formatCalendarLead, type CalendarLeadUnit } from '../custom-agent/shared'
import { Field, FieldErrorText } from '../drawers/Field'
import { Switch } from '../primitives'
import {
  DEFAULT_RULE,
  ScheduleBuilder,
  coerceRule,
  cronToRuleSeed,
  hostTimezone,
  newScheduleValue,
  sentenceText
} from '../schedule'
import { SwitchCard, TextButton } from './controls'
import {
  addTrigger,
  chooseMode,
  editTrigger,
  removeTrigger,
  restoreTrigger,
  setTriggerEnabled,
  triggerEntries,
  triggerError,
  turnOffTriggers,
  turnedOffCount,
  undoTurnOff,
  updateDraft,
  whenMode,
  type PatternField,
  type TriggerDraft,
  type TriggerField,
  type TriggerForm
} from './customTriggerForm'
import { INPUT_STYLE } from './inputStyle'
import type { FieldError } from './useFieldError'

type Translate = (key: string, opts?: Record<string, unknown>) => string

/** 「按事件」档内的事件种类。 */
const EVENT_KINDS = ['email_filter', 'calendar_event_change', 'calendar_before_start'] as const
const MONO_INPUT = { ...INPUT_STYLE, fontFamily: 'var(--font-mono, monospace)' }
const HINT_CLASS = 'text-[11.5px] leading-[1.5] text-ink-fg-3'

function timezoneName(locale: string, timezone: string): string {
  if (timezone === 'UTC') return timezone
  try {
    const parts = new Intl.DateTimeFormat(locale, {
      timeZone: timezone,
      timeZoneName: 'longGeneric'
    }).formatToParts(new Date())
    return parts.find((part) => part.type === 'timeZoneName')?.value ?? timezone
  } catch {
    return timezone
  }
}

function triggerSummary(t: Translate, locale: string, entry: CustomAgentTriggerV2Entry): string {
  if (entry.kind === 'cron') {
    return t('agents.custom.trigger.legacyCron', {
      cron: entry.cron,
      tz: timezoneName(locale, entry.timezone || 'UTC')
    })
  }
  if (entry.kind === 'schedule') {
    return t('agents.custom.trigger.scheduleIn', {
      sentence: sentenceText(t, locale, coerceRule(entry.rule)),
      tz: timezoneName(locale, entry.timezone)
    })
  }
  if (entry.kind === 'calendar_event_change') {
    return t('agents.custom.trigger.triggerCalendarChange')
  }
  if (entry.kind === 'calendar_before_start') {
    return t('agents.custom.trigger.triggerCalendarBefore', {
      lead: formatCalendarLead(t, entry.lead_seconds)
    })
  }
  return [
    entry.sender_pattern,
    entry.subject_pattern,
    entry.folders?.join(', '),
    // 线程 id 是一长串内部编号，读不出是哪封，只说有几条。
    entry.thread_ids?.length
      ? t('agents.custom.trigger.threadCount', { count: entry.thread_ids.length })
      : null
  ]
    .filter(Boolean)
    .join(' · ')
}

export function CustomTriggerSection({
  form,
  onChange,
  multi,
  calendarEvents,
  changed,
  agentOn,
  fieldError
}: {
  form: TriggerForm
  onChange: (next: TriggerForm) => void
  /** 能存多条触发条件（TRIGGER_V2）。false 时没有列表，也没有单条的启用开关。 */
  multi: boolean
  /** 日历类事件可选。 */
  calendarEvents: boolean
  /** 触发条件有没保存的改动。 */
  changed: boolean
  /** 页头「启用此 Agent」开着。 */
  agentOn: boolean
  fieldError: Pick<FieldError<TriggerField>, 'props' | 'show'>
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const locale = i18n.language || 'zh-CN'
  const mode = whenMode(form)
  const { editing } = form
  const draft = editing?.draft
  const editingOn = editing !== null && form.entries[editing.index].enabled
  const invalid = triggerError(form)
  const turnedOff = changed ? turnedOffCount(form) : 0
  const entries = triggerEntries(form)

  /** 换编辑目标之前先把正在编辑的那条写回列表；没填对就停在原地，在字段下面说明。 */
  const switchTo = (next: (form: TriggerForm) => TriggerForm): void => {
    if (invalid) fieldError.show(invalid.field, t(invalid.key))
    else onChange(next(form))
  }
  const update = (patch: Partial<TriggerDraft>): void => onChange(updateDraft(form, patch))
  // 撤销时草稿可能已经又改过，放回要基于那时的草稿。
  const latest = useLiveBox({ form, onChange })
  /** 删除一条：立刻从草稿里拿掉，提示里可以撤销，撤销后放回原位。草稿没保存前都不生效。 */
  const remove = (index: number): void => {
    const entry = form.entries[index]
    const kind = t(`agents.custom.trigger.kind.${entry.kind}`)
    const summary = triggerSummary(t, locale, entry)
    runUndoable({
      mode: 'reverse',
      label: t('agents.custom.trigger.deleted', {
        name: summary ? `${kind} · ${summary}` : kind
      }),
      apply: () => onChange(removeTrigger(form, index)),
      revert: () => {
        const now = latest.get()
        now.onChange(restoreTrigger(now.form, index, entry))
      },
      undoneTitle: false
    })
  }

  const running = entries.filter((entry) => entry.enabled)
  const afterSave = ((): string | null => {
    if (mode === 'manual' || invalid) return null
    if (running.length === 0) return t('agentSettings.when.triggerOff')
    if (!agentOn) return t('agentSettings.when.agentOff')
    const sentence = running
      .map((entry) => triggerSummary(t, locale, entry))
      .join(t('agentSettings.when.separator'))
    return t(`agentSettings.when.${changed ? 'willRun' : 'runs'}`, { sentence })
  })()

  return (
    <Field label={t('agents.custom.trigger.label')} hint={t('agents.custom.trigger.hint')}>
      {multi && entries.length > 0 && (
        <div className="mb-2.5 flex flex-col gap-2">
          {entries.map((entry, index) => {
            const active = editing?.index === index
            return (
              <div
                key={entry.id ?? `new-${index}`}
                data-trigger-row
                className={cn(
                  'flex items-center gap-2 rounded-[8px] border p-2',
                  active
                    ? 'border-[var(--hairline-strong)] bg-ink-fg/[0.07]'
                    : 'border-ink-border-soft'
                )}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-[12.5px]">
                    {t(`agents.custom.trigger.kind.${entry.kind}`)}
                    {active && (
                      <span className="text-[11.5px] text-ink-fg-3">
                        {t('agents.custom.trigger.editing')}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-[11.5px] text-ink-fg-3">
                    {active && editing.fresh
                      ? t('agents.custom.trigger.draftEntry')
                      : triggerSummary(t, locale, entry)}
                  </div>
                </div>
                <span aria-hidden className="shrink-0 text-[11.5px] text-ink-fg-3">
                  {t(`agents.custom.trigger.${entry.enabled ? 'on' : 'off'}`)}
                </span>
                <Switch
                  on={entry.enabled}
                  ariaLabel={t('agents.custom.trigger.enabled')}
                  onChange={(on) => onChange(setTriggerEnabled(form, index, on))}
                />
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={active}
                  onClick={() => switchTo((current) => editTrigger(current, index))}
                >
                  {t('agents.custom.trigger.edit')}
                </button>
                <button type="button" className="btn-ghost" onClick={() => remove(index)}>
                  {t('agents.custom.trigger.delete')}
                </button>
              </div>
            )
          })}
          <button type="button" className="btn-ghost" onClick={() => switchTo(addTrigger)}>
            {t('agents.custom.trigger.add')}
          </button>
        </div>
      )}

      <div
        className="seg"
        style={{ width: '100%' }}
        role="group"
        aria-label={t('agents.custom.trigger.label')}
      >
        {(['manual', 'timed', 'event'] as const).map((option) => (
          <button
            key={option}
            type="button"
            className={mode === option ? 'on' : ''}
            aria-pressed={mode === option}
            style={{ flex: 1, justifyContent: 'center' }}
            onClick={() => {
              if (option === 'manual') {
                if (mode !== 'manual') onChange(turnOffTriggers(form))
                return
              }
              // 只能存一条时不另起一条，把原来那条启用后就地换类型。
              const replace = !multi && !editing && form.entries.length === 1
              onChange(
                chooseMode(
                  replace ? editTrigger(setTriggerEnabled(form, 0, true), 0) : form,
                  option
                )
              )
            }}
          >
            {t(`agentSettings.when.${option}`)}
          </button>
        ))}
      </div>

      {mode === 'manual' && (
        <>
          <div data-testid="when-manual-hint" className={cn(HINT_CLASS, 'mt-2')}>
            {t('agentSettings.when.manualHint', { tab: t('team.tabs.chat') })}
          </div>
          {turnedOff > 0 && (
            <div
              role="status"
              className="mt-2 flex flex-wrap items-center gap-x-3 text-[12px] leading-[1.5] text-ink-fg-2"
            >
              {multi
                ? t('agentSettings.when.disableNotice', { n: turnedOff })
                : t('agents.custom.trigger.noneHint')}
              <TextButton onClick={() => onChange(undoTurnOff(form))}>
                {t('common.undo')}
              </TextButton>
            </div>
          )}
        </>
      )}
      {afterSave && (
        <div
          data-testid="when-after-save"
          className="mt-2 flex flex-wrap items-center gap-x-3 text-[12px] leading-[1.5] text-ink-fg-2"
        >
          {afterSave}
          {running.length === 0 && editing && (
            <TextButton onClick={() => onChange(setTriggerEnabled(form, editing.index, true))}>
              {t('agents.custom.trigger.enabled')}
            </TextButton>
          )}
        </div>
      )}

      {draft && draft.kind !== 'cron' && (
        <div
          className="seg"
          style={{ width: '100%', marginTop: 8 }}
          role="group"
          aria-label={t('agentSettings.when.eventKindLabel')}
        >
          {EVENT_KINDS.filter((kind) => calendarEvents || !kind.startsWith('calendar_')).map(
            (kind) => (
              <button
                key={kind}
                type="button"
                className={draft.kind === kind ? 'on' : ''}
                aria-pressed={draft.kind === kind}
                style={{ flex: 1, justifyContent: 'center' }}
                onClick={() => update({ kind })}
              >
                {t(`agents.custom.trigger.kind.${kind}`)}
              </button>
            )
          )}
        </div>
      )}

      {draft?.kind === 'cron' && draft.cronMode === 'schedule' && (
        <div style={{ marginTop: 12 }}>
          <ScheduleBuilder
            value={draft.schedule}
            onChange={(schedule) => update({ schedule })}
            inactive={!agentOn || !editingOn}
          />
        </div>
      )}
      {draft?.kind === 'cron' && draft.cronMode === 'legacy' && (
        <LegacyCronEditor draft={draft} update={update} cronField={fieldError.props('cron')} />
      )}
      {draft?.kind === 'email_filter' && (
        <EmailFilterEditor
          draft={draft}
          update={update}
          threadIds={multi}
          field={fieldError.props('emailPredicate')}
          patternField={(f) => fieldError.props(f)}
        />
      )}
      {(draft?.kind === 'calendar_event_change' || draft?.kind === 'calendar_before_start') && (
        <CalendarEditor
          draft={draft}
          update={update}
          leadField={fieldError.props('calendarLead')}
          patternField={(f) => fieldError.props(f)}
        />
      )}

      {multi && editing && (
        <div style={{ marginTop: 10 }}>
          <SwitchCard
            label={t('agents.custom.trigger.enabled')}
            on={editingOn}
            onChange={(on) => onChange(setTriggerEnabled(form, editing.index, on))}
          />
        </div>
      )}
    </Field>
  )
}

type EditorProps = { draft: TriggerDraft; update: (patch: Partial<TriggerDraft>) => void }
type ErrorSlot = { id: string; error: string | undefined }
type PatternSlots = (field: PatternField) => ErrorSlot

/** 带短标签的输入框：填了内容后也看得出这一栏是什么，读屏也读得到。说明和示例留在占位文字里。 */
function LabeledInput({
  label,
  value,
  placeholder,
  onChange,
  mono = false,
  slot
}: {
  label: string
  value: string
  placeholder: string
  onChange: (value: string) => void
  mono?: boolean
  slot?: ErrorSlot
}): React.ReactElement {
  return (
    <div id={slot?.id}>
      <label className="flex flex-col gap-1">
        <span className="text-[12px] text-ink-fg-2">{label}</span>
        <input
          type="text"
          value={value}
          placeholder={placeholder}
          aria-invalid={slot?.error ? true : undefined}
          onChange={(e) => onChange(e.target.value)}
          style={mono ? MONO_INPUT : INPUT_STYLE}
        />
      </label>
      {slot?.error && <FieldErrorText>{slot.error}</FieldErrorText>}
    </div>
  )
}

function LegacyCronEditor({
  draft,
  update,
  cronField
}: EditorProps & { cronField: ErrorSlot }): React.ReactElement {
  const { t } = useTranslation()
  // UTC 置顶 + 全 IANA 时区（去重 UTC，防 SelectItem key 撞）。
  const tzOptions = ['UTC', ...Intl.supportedValuesOf('timeZone').filter((z) => z !== 'UTC')]
  return (
    <div className="mt-2.5 flex flex-col gap-2.5">
      <div id={cronField.id}>
        <input
          type="text"
          value={draft.cron}
          placeholder="0 9 * * 1-5"
          onChange={(e) => update({ cron: e.target.value })}
          style={MONO_INPUT}
        />
        {cronField.error && <FieldErrorText>{cronField.error}</FieldErrorText>}
        <div className={cn(HINT_CLASS, 'mt-1.5')}>{t('agents.custom.trigger.cronHint')}</div>
      </div>
      <Select value={draft.cronTimezone} onValueChange={(cronTimezone) => update({ cronTimezone })}>
        <SelectTrigger>
          <SelectValue placeholder={t('agents.custom.trigger.tz')} />
        </SelectTrigger>
        <SelectContent className="z-[70]">
          {tzOptions.map((tz) => (
            <SelectItem key={tz} value={tz}>
              {tz}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {/* 升级入口：**单向** —— 构建器的值模型不覆盖任意 cron，回不去才是诚实的。 */}
      <button
        type="button"
        className="btn-ghost"
        style={{ fontFamily: 'inherit', alignSelf: 'flex-start' }}
        onClick={() =>
          update({
            cronMode: 'schedule',
            schedule: newScheduleValue(
              cronToRuleSeed(draft.cron) ?? {
                ...DEFAULT_RULE,
                freq: 'weekly',
                weekdays: [1, 2, 3, 4, 5]
              },
              draft.cronTimezone || hostTimezone()
            )
          })
        }
      >
        {t('agents.custom.trigger.upgradeToBuilder')}
      </button>
      <div className={HINT_CLASS}>{t('agents.custom.trigger.legacyCronHint')}</div>
    </div>
  )
}

function EmailFilterEditor({
  draft,
  update,
  threadIds,
  field,
  patternField
}: EditorProps & {
  threadIds: boolean
  field: ErrorSlot
  patternField: PatternSlots
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div id={field.id} className="mt-2.5 flex flex-col gap-2.5">
      <LabeledInput
        label={t('agents.custom.trigger.fieldLabel.sender')}
        value={draft.senderPattern}
        placeholder={t('agents.custom.trigger.senderPlaceholder')}
        onChange={(senderPattern) => update({ senderPattern })}
        mono
        slot={patternField('senderPattern')}
      />
      <LabeledInput
        label={t('agents.custom.trigger.fieldLabel.subject')}
        value={draft.subjectPattern}
        placeholder={t('agents.custom.trigger.subjectPlaceholder')}
        onChange={(subjectPattern) => update({ subjectPattern })}
        mono
        slot={patternField('subjectPattern')}
      />
      <LabeledInput
        label={t('agents.custom.trigger.fieldLabel.folders')}
        value={draft.folders}
        placeholder={t('agents.custom.trigger.foldersPlaceholder')}
        onChange={(folders) => update({ folders })}
      />
      {threadIds && (
        <LabeledInput
          label={t('agents.custom.trigger.fieldLabel.threads')}
          value={draft.threadIds}
          placeholder={t('agents.custom.trigger.threadIdsPlaceholder')}
          onChange={(threadIds) => update({ threadIds })}
        />
      )}
      {field.error && <FieldErrorText>{field.error}</FieldErrorText>}
      <div className={HINT_CLASS}>{t('agents.custom.trigger.emailHint')}</div>
    </div>
  )
}

function CalendarEditor({
  draft,
  update,
  leadField,
  patternField
}: EditorProps & { leadField: ErrorSlot; patternField: PatternSlots }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="mt-2.5 flex flex-col gap-2.5">
      <LabeledInput
        label={t('agents.custom.trigger.fieldLabel.title')}
        value={draft.titlePattern}
        placeholder={t('agents.custom.trigger.titlePatternPlaceholder')}
        onChange={(titlePattern) => update({ titlePattern })}
        mono
        slot={patternField('titlePattern')}
      />
      <LabeledInput
        label={t('agents.custom.trigger.fieldLabel.organizer')}
        value={draft.organizerPattern}
        placeholder={t('agents.custom.trigger.organizerPatternPlaceholder')}
        onChange={(organizerPattern) => update({ organizerPattern })}
        mono
        slot={patternField('organizerPattern')}
      />
      <LabeledInput
        label={t('agents.custom.trigger.fieldLabel.attendee')}
        value={draft.attendeePattern}
        placeholder={t('agents.custom.trigger.attendeePatternPlaceholder')}
        onChange={(attendeePattern) => update({ attendeePattern })}
        mono
        slot={patternField('attendeePattern')}
      />
      <LabeledInput
        label={t('agents.custom.trigger.fieldLabel.calendars')}
        value={draft.calendarIds}
        placeholder={t('agents.custom.trigger.calendarIdsPlaceholder')}
        onChange={(calendarIds) => update({ calendarIds })}
      />
      {draft.kind === 'calendar_before_start' && (
        <div id={leadField.id}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 150px', gap: 10 }}>
            <input
              type="number"
              min={1}
              value={draft.leadAmount}
              aria-label={t('agents.custom.trigger.leadLabel')}
              onChange={(e) => update({ leadAmount: Number(e.target.value) })}
              style={INPUT_STYLE}
            />
            <Select
              value={draft.leadUnit}
              onValueChange={(unit) => update({ leadUnit: unit as CalendarLeadUnit })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="z-[70]">
                <SelectItem value="minutes">
                  {t('agents.custom.trigger.leadUnitMinutes')}
                </SelectItem>
                <SelectItem value="hours">{t('agents.custom.trigger.leadUnitHours')}</SelectItem>
                <SelectItem value="days">{t('agents.custom.trigger.leadUnitDays')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {leadField.error && <FieldErrorText>{leadField.error}</FieldErrorText>}
        </div>
      )}
      <div className={HINT_CLASS}>{t('agents.custom.trigger.calendarHint')}</div>
    </div>
  )
}
