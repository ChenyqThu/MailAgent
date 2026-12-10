// P4a agent-config lane — 配置页共用小控件。
//
// • ModelGroup：模型统一成「主力 + 失败时回退」一组（r7 §三 判据 1 —— 结束
//   Fallback / 兜底 / 轻活三个名字的分裂）。只管布局与统一文案，两个 Select 由各表单
//   自带（各家的哨兵值映射到不同存储载体，不在这里归一）。
// • DailyHourSchedule：画像 / 治理「每日运行时刻 0–23」并进排程编辑器的 UI 语言
//   （句子块 + 时刻行，视觉对齐 ScheduleBuilder），但受限成「每天 HH:00」。
//   🔴 写回格式不变：它只吐 0–23 的整数，trigger_json 仍存 {fire_hour,…} 字面字段
//   （profile_config.py 行内热读这个形状），绝不产出 schedule envelope。
// • ChoiceChip / SwitchCard：抽屉里手抄了十来份的 chip / 开关卡收敛成一份。
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FieldErrorText } from '../drawers/Field'
import { Switch } from '../primitives'
import { INPUT_STYLE } from './inputStyle'

export function ChoiceChip({
  on,
  onClick,
  disabled,
  children
}: {
  on: boolean
  onClick: () => void
  disabled?: boolean
  children: React.ReactNode
}): React.ReactElement {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      style={{
        padding: '6px 12px',
        borderRadius: 8,
        fontFamily: 'inherit',
        fontSize: 13,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        color: on ? 'rgb(var(--c-accent))' : 'rgb(var(--ink-fg-2))',
        background: on ? 'rgb(var(--c-accent) / 0.14)' : 'rgb(var(--ink-1) / 0.5)',
        border: `1px solid ${on ? 'rgb(var(--c-accent))' : 'rgb(var(--ink-border))'}`,
        transition:
          'color 120ms cubic-bezier(0.4,0,0.2,1), background-color 120ms cubic-bezier(0.4,0,0.2,1), border-color 120ms cubic-bezier(0.4,0,0.2,1)'
      }}
    >
      {children}
    </button>
  )
}

/** 跟在一句话后面的文字按钮（「撤销」「放弃修改」）。 */
export function TextButton({
  onClick,
  children
}: {
  onClick: () => void
  children: string
}): React.ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      className="shrink-0 font-medium text-ink-fg underline-offset-2 hover:underline"
    >
      {children}
    </button>
  )
}

/** 分区卡内的「一行设置」统一形态：左标题（+ 副说明），右控件。开关行走 SwitchCard，
 *  其余控件（数字框 / 下拉 / 一组按钮）走 SettingRow —— 两者共用同一副外壳配方，
 *  卡内不再出现各写一遍的裸 flex 行。 */
const ROW_CLASS =
  'flex items-center gap-3 rounded-[var(--r-ctl)] border border-ink-border-soft bg-ink-1/50 px-3.5 py-3'

function RowLabel({ label, hint }: { label: string; hint?: string }): React.ReactElement {
  return (
    <div className="min-w-0 flex-1">
      <div className="text-[13px] font-medium leading-[1.4] text-ink-fg">{label}</div>
      {hint && <div className="mt-0.5 text-[11.5px] leading-[1.5] text-ink-fg-3">{hint}</div>}
    </div>
  )
}

export function SettingRow({
  id,
  label,
  hint,
  error,
  children
}: {
  id?: string
  label: string
  hint?: string
  /** 这一行没通过校验的原因，显示在行下面。 */
  error?: string
  /** 右侧控件。自带 aria-label（本行的 label 不绑 htmlFor，控件多为非原生元素）。 */
  children: React.ReactNode
}): React.ReactElement {
  return (
    <div id={id}>
      <div className={ROW_CLASS}>
        <RowLabel label={label} hint={hint} />
        <div className="shrink-0">{children}</div>
      </div>
      {error && <FieldErrorText>{error}</FieldErrorText>}
    </div>
  )
}

/** 行内数字框。清空准备重填时不上报（空串会被当成 0 存下去），留空离开就回到原来的数。 */
export function NumberInput({
  label,
  value,
  onChange,
  min,
  max
}: {
  label: string
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
}): React.ReactElement {
  const [editing, setEditing] = useState<{ text: string; before: number } | null>(null)
  return (
    <input
      type="number"
      aria-label={label}
      min={min}
      max={max}
      value={editing?.text ?? value}
      onChange={(e) => {
        const text = e.target.value
        setEditing((prev) => ({ text, before: prev?.before ?? value }))
        if (text !== '') onChange(Number(text))
      }}
      onBlur={() => {
        if (editing?.text === '') onChange(editing.before)
        setEditing(null)
      }}
      style={{ ...INPUT_STYLE, width: 110 }}
    />
  )
}

export function SwitchCard({
  label,
  hint,
  on,
  onChange,
  disabled
}: {
  label: string
  hint?: string
  on: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
}): React.ReactElement {
  return (
    <div className={ROW_CLASS}>
      <RowLabel label={label} hint={hint} />
      <span
        className="shrink-0"
        style={disabled ? { opacity: 0.5, pointerEvents: 'none' } : undefined}
      >
        <Switch on={on} ariaLabel={label} onChange={onChange} />
      </span>
    </div>
  )
}

export function ModelGroup({
  primary,
  fallback
}: {
  primary: React.ReactNode
  /** 缺省 = 该成员没有行级回退链（报告 / 搜索 / 自定义），只渲染主力行。 */
  fallback?: React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  // 与 Field / SettingRow 的标题同一档（13 / medium），只是靠左定宽成两行标签列。
  const rowLabel: React.CSSProperties = {
    width: 84,
    flexShrink: 0,
    fontSize: 13,
    fontWeight: 500,
    color: 'rgb(var(--ink-fg-2))'
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="flex items-center" style={{ gap: 10 }}>
        <span style={rowLabel}>{t('agentSettings.model.primary')}</span>
        <div style={{ flex: 1, minWidth: 0 }}>{primary}</div>
      </div>
      {fallback && (
        <>
          <div className="flex items-center" style={{ gap: 10 }}>
            <span style={rowLabel}>{t('agentSettings.model.fallback')}</span>
            <div style={{ flex: 1, minWidth: 0 }}>{fallback}</div>
          </div>
          <div style={{ fontSize: 11.5, color: 'rgb(var(--ink-fg-3))', lineHeight: 1.5 }}>
            {t('agentSettings.model.note')}
          </div>
        </>
      )}
    </div>
  )
}

const HOURS = Array.from({ length: 24 }, (_, i) => i)

export function DailyHourSchedule({
  hour,
  onHourChange
}: {
  hour: number
  onHourChange: (h: number) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const timeText = `${String(hour).padStart(2, '0')}:00`
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* 句子块 —— 与 ScheduleBuilder 的「活的句子」同一装饰配方（--ink-1 半透 + soft 边）。 */}
      <div
        style={{
          padding: '8px 10px',
          borderRadius: 'var(--r-ctl)',
          background: 'rgb(var(--ink-1) / 0.55)',
          border: '1px solid rgb(var(--ink-border-soft))'
        }}
      >
        <p
          data-testid="daily-hour-sentence"
          style={{
            margin: 0,
            minHeight: '1.5em',
            fontSize: 14,
            lineHeight: 1.5,
            fontWeight: 500,
            letterSpacing: '-0.01em',
            color: 'rgb(var(--ink-fg))'
          }}
        >
          {t('agentSettings.when.dailySentence', { time: timeText })}
        </p>
      </div>
      <div className="flex items-center" style={{ gap: 8, minHeight: 30 }}>
        <span
          style={{
            width: 52,
            flexShrink: 0,
            fontSize: 12,
            fontWeight: 500,
            color: 'rgb(var(--ink-fg-2))'
          }}
        >
          {t('agents.schedule.at')}
        </span>
        <select
          value={hour}
          aria-label={t('agentSettings.when.dailyHourLabel')}
          onChange={(e) => onHourChange(Number(e.target.value))}
          style={{
            fontFamily: 'inherit',
            fontSize: 13,
            color: 'rgb(var(--ink-fg))',
            background: 'rgb(var(--ink-1) / 0.55)',
            border: '1px solid rgb(var(--ink-border))',
            borderRadius: 'var(--r-ctl)',
            padding: '6px 9px'
          }}
        >
          {HOURS.map((h) => (
            <option key={h} value={h}>
              {String(h).padStart(2, '0')}
            </option>
          ))}
        </select>
        <span style={{ fontSize: 13, color: 'rgb(var(--ink-fg-2))' }}>:00</span>
      </div>
      <div style={{ fontSize: 11.5, color: 'rgb(var(--ink-fg-3))', lineHeight: 1.5 }}>
        {t('agentSettings.when.dailyHourOnly')}
      </div>
    </div>
  )
}
