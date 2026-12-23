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
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { Switch } from '@shared/components/ui/switch'
import { FieldError as ErrorText } from '@shared/components/settings/parts/FieldError'
import { Row } from '@shared/components/settings/parts/Row'
import { SettingSelect } from '@shared/components/settings/parts/SettingSelect'
import { Pencil, PlusIcon, Trash2 } from '@shared/components/icons'

import { formatCalendarLead, type CalendarLeadUnit } from '../custom-agent/shared'
import {
  DEFAULT_RULE,
  ScheduleBuilder,
  coerceRule,
  cronToRuleSeed,
  hostTimezone,
  newScheduleValue,
  sentenceText
} from '../schedule'
import { TextButton } from './controls'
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
import type { FieldError } from './useFieldError'

type Translate = (key: string, opts?: Record<string, unknown>) => string

/** 「按事件」档内的事件种类。 */
const EVENT_KINDS = ['email_filter', 'calendar_event_change', 'calendar_before_start'] as const
const HINT_CLASS = 'text-aux text-ink-fg-2'
const EDITOR_CLASS = 'flex flex-col gap-2.5'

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

  const eventKindBar = draft && draft.kind !== 'cron' && (
    <div
      className="seg self-start"
      role="group"
      aria-label={t('agentSettings.when.eventKindLabel')}
    >
      {EVENT_KINDS.filter((kind) => calendarEvents || !kind.startsWith('calendar_')).map((kind) => (
        <button
          key={kind}
          type="button"
          className={draft.kind === kind ? 'on' : ''}
          aria-pressed={draft.kind === kind}
          onClick={() => update({ kind })}
        >
          {t(`agents.custom.trigger.kind.${kind}`)}
        </button>
      ))}
    </div>
  )

  const editor = draft && (
    <div className="flex flex-col gap-3 pb-3 pt-1">
      {eventKindBar}
      {draft.kind === 'cron' && draft.cronMode === 'schedule' && (
        <ScheduleBuilder
          value={draft.schedule}
          onChange={(schedule) => update({ schedule })}
          inactive={!agentOn || !editingOn}
        />
      )}
      {draft.kind === 'cron' && draft.cronMode === 'legacy' && (
        <LegacyCronEditor draft={draft} update={update} cronField={fieldError.props('cron')} />
      )}
      {draft.kind === 'email_filter' && (
        <EmailFilterEditor
          draft={draft}
          update={update}
          threadIds={multi}
          field={fieldError.props('emailPredicate')}
          patternField={(f) => fieldError.props(f)}
        />
      )}
      {(draft.kind === 'calendar_event_change' || draft.kind === 'calendar_before_start') && (
        <CalendarEditor
          draft={draft}
          update={update}
          leadField={fieldError.props('calendarLead')}
          patternField={(f) => fieldError.props(f)}
        />
      )}
    </div>
  )

  return (
    <>
      <div>
        <Row label={t('agents.custom.trigger.label')} helper={t('agents.custom.trigger.hint')}>
          <div className="seg" role="group" aria-label={t('agents.custom.trigger.label')}>
            {(['manual', 'timed', 'event'] as const).map((option) => (
              <button
                key={option}
                type="button"
                className={mode === option ? 'on' : ''}
                aria-pressed={mode === option}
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
        </Row>

        {mode === 'manual' && (
          <div className="pb-2.5">
            <p data-testid="when-manual-hint" className={HINT_CLASS}>
              {t('agentSettings.when.manualHint', { tab: t('team.tabs.chat') })}
            </p>
            {turnedOff > 0 && (
              <div
                role="status"
                className="mt-1 flex flex-wrap items-center gap-x-3 text-aux text-ink-fg-2"
              >
                {multi
                  ? t('agentSettings.when.disableNotice', { n: turnedOff })
                  : t('agents.custom.trigger.noneHint')}
                <TextButton onClick={() => onChange(undoTurnOff(form))}>
                  {t('common.undo')}
                </TextButton>
              </div>
            )}
          </div>
        )}
        {afterSave && (
          <div
            data-testid="when-after-save"
            className="flex flex-wrap items-center gap-x-3 pb-2.5 text-aux text-ink-fg-2"
          >
            {afterSave}
            {running.length === 0 && editing && (
              <TextButton onClick={() => onChange(setTriggerEnabled(form, editing.index, true))}>
                {t('agents.custom.trigger.enabled')}
              </TextButton>
            )}
          </div>
        )}
      </div>

      {multi
        ? entries.map((entry, index) => {
            const active = editing?.index === index
            return (
              <div key={entry.id ?? `new-${index}`} data-trigger-row>
                <Row
                  label={
                    <>
                      {t(`agents.custom.trigger.kind.${entry.kind}`)}
                      {active && (
                        <span className="ml-2 text-aux text-ink-fg-2">
                          {t('agents.custom.trigger.editing')}
                        </span>
                      )}
                    </>
                  }
                  helper={
                    active && editing.fresh
                      ? t('agents.custom.trigger.draftEntry')
                      : triggerSummary(t, locale, entry)
                  }
                  trailing={
                    <span aria-hidden>
                      {t(`agents.custom.trigger.${entry.enabled ? 'on' : 'off'}`)}
                    </span>
                  }
                >
                  <div className="flex items-center gap-1">
                    <Switch
                      checked={entry.enabled}
                      aria-label={t('agents.custom.trigger.enabled')}
                      onCheckedChange={(on) => onChange(setTriggerEnabled(form, index, on))}
                      className="mr-1"
                    />
                    <HoverTip asChild text={t('agents.custom.trigger.edit')}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="size-7 px-0"
                        aria-label={t('agents.custom.trigger.edit')}
                        disabled={active}
                        onClick={() => switchTo((current) => editTrigger(current, index))}
                      >
                        <Pencil aria-hidden className="size-3.5" />
                      </Button>
                    </HoverTip>
                    <HoverTip asChild text={t('agents.custom.trigger.delete')}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="size-7 px-0"
                        aria-label={t('agents.custom.trigger.delete')}
                        onClick={() => remove(index)}
                      >
                        <Trash2 aria-hidden className="size-3.5" />
                      </Button>
                    </HoverTip>
                  </div>
                </Row>
                {active && editor}
              </div>
            )
          })
        : editor}

      {multi && entries.length > 0 && (
        <div className="py-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-ml-2.5"
            onClick={() => switchTo(addTrigger)}
          >
            <PlusIcon aria-hidden size={14} />
            {t('agents.custom.trigger.add')}
          </Button>
        </div>
      )}
    </>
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
      <label className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-x-3">
        <span className="text-aux text-ink-fg-2">{label}</span>
        <Input
          type="text"
          value={value}
          placeholder={placeholder}
          aria-invalid={slot?.error ? true : undefined}
          aria-describedby={slot?.error ? `${slot.id}-error` : undefined}
          onChange={(e) => onChange(e.target.value)}
          className={mono ? 'font-mono' : undefined}
        />
      </label>
      {slot?.error && (
        <div className="ml-[76px]">
          <SlotError slot={slot} />
        </div>
      )}
    </div>
  )
}

function SlotError({ slot }: { slot: ErrorSlot }): React.ReactElement | null {
  return <ErrorText id={`${slot.id}-error`} message={slot.error ?? null} />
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
    <div className={EDITOR_CLASS}>
      <div id={cronField.id}>
        <Input
          type="text"
          value={draft.cron}
          placeholder="0 9 * * 1-5"
          aria-invalid={cronField.error ? true : undefined}
          aria-describedby={cronField.error ? `${cronField.id}-error` : undefined}
          onChange={(e) => update({ cron: e.target.value })}
          className="font-mono"
        />
        <SlotError slot={cronField} />
        <div className={`${HINT_CLASS} mt-1`}>{t('agents.custom.trigger.cronHint')}</div>
      </div>
      <Select value={draft.cronTimezone} onValueChange={(cronTimezone) => update({ cronTimezone })}>
        <SelectTrigger className="w-auto min-w-[200px] self-start">
          <SelectValue placeholder={t('agents.custom.trigger.tz')} />
        </SelectTrigger>
        <SelectContent>
          {tzOptions.map((tz) => (
            <SelectItem key={tz} value={tz}>
              {tz}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {/* 升级入口：**单向** —— 构建器的值模型不覆盖任意 cron，回不去才是诚实的。 */}
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="self-start"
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
      </Button>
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
    <div id={field.id} className={EDITOR_CLASS}>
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
      <SlotError slot={field} />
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
    <div className={EDITOR_CLASS}>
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
          <div className="flex items-center gap-3">
            <span className="w-16 shrink-0 text-aux text-ink-fg-2">
              {t('agents.custom.trigger.leadLabel')}
            </span>
            <Input
              type="number"
              min={1}
              value={draft.leadAmount}
              aria-label={t('agents.custom.trigger.leadLabel')}
              aria-invalid={leadField.error ? true : undefined}
              aria-describedby={leadField.error ? `${leadField.id}-error` : undefined}
              onChange={(e) => update({ leadAmount: Number(e.target.value) })}
              className="w-24 tabular-nums"
            />
            <SettingSelect<CalendarLeadUnit>
              value={draft.leadUnit}
              onChange={(leadUnit) => update({ leadUnit })}
              options={[
                { value: 'minutes', label: t('agents.custom.trigger.leadUnitMinutes') },
                { value: 'hours', label: t('agents.custom.trigger.leadUnitHours') },
                { value: 'days', label: t('agents.custom.trigger.leadUnitDays') }
              ]}
            />
          </div>
          <div className="ml-[76px]">
            <SlotError slot={leadField} />
          </div>
        </div>
      )}
      <div className={HINT_CLASS}>{t('agents.custom.trigger.calendarHint')}</div>
    </div>
  )
}
