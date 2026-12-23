// 成员设置表单共用的小控件，行距和字号跟设置页的 Row 一致。
//
// 🔴 DailyHourSchedule 只吐 0–23 的整数，trigger_json 仍存 {fire_hour,…} 字面字段
// （profile_config.py 行内热读这个形状），绝不产出 schedule envelope。
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { FieldError } from '@shared/components/settings/parts/FieldError'
import { Row } from '@shared/components/settings/parts/Row'
import { SettingSelect } from '@shared/components/settings/parts/SettingSelect'
import { Button } from '@shared/components/ui/button'
import { Checkbox } from '@shared/components/ui/checkbox'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { Input } from '@shared/components/ui/input'
import { Switch } from '@shared/components/ui/switch'
import { cn } from '@shared/lib/cn'

/** 可以收起的一段，收起时不挂载里面的内容（有的一打开就要发请求）。 */
export function Fold({
  label,
  defaultOpen = false,
  testId,
  className,
  bodyClassName,
  children
}: {
  label: string
  defaultOpen?: boolean
  testId?: string
  className?: string
  bodyClassName?: string
  children: React.ReactNode
}): React.ReactElement {
  const regionId = useId()
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className={className}>
      <button
        type="button"
        data-testid={testId}
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full items-center gap-1.5 rounded-[var(--r-ctl)] py-2.5 text-left text-aux text-ink-fg-1 transition-colors duration-fast ease-standard hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
      >
        <CollapseChevron expanded={open} size={14} className="text-ink-fg-2" />
        {label}
      </button>
      <CollapsibleRegion id={regionId} expanded={open} unmountOnExit bodyClassName={bodyClassName}>
        {children}
      </CollapsibleRegion>
    </div>
  )
}

/** 可以多选的一组勾选项，横排，放不下就换行。 */
export function CheckGroup<T extends string>({
  label,
  options,
  selected,
  onChange,
  disabled = false
}: {
  /** 整组的读屏名。 */
  label: string
  options: readonly { value: T; label: string }[]
  selected: readonly T[]
  onChange: (next: T[]) => void
  disabled?: boolean
}): React.ReactElement {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-x-5 gap-y-2">
      {options.map((option) => (
        <CheckItem
          key={option.value}
          checked={selected.includes(option.value)}
          disabled={disabled}
          onChange={(on) =>
            onChange(
              on ? [...selected, option.value] : selected.filter((value) => value !== option.value)
            )
          }
        >
          {option.label}
        </CheckItem>
      ))}
    </div>
  )
}

export function CheckItem({
  checked,
  onChange,
  disabled = false,
  className,
  children
}: {
  checked: boolean
  onChange: (on: boolean) => void
  disabled?: boolean
  className?: string
  children: React.ReactNode
}): React.ReactElement {
  return (
    <label
      className={cn(
        'inline-flex min-w-0 items-center gap-2 text-aux text-ink-fg',
        disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
        className
      )}
    >
      <Checkbox checked={checked} disabled={disabled} onCheckedChange={onChange} />
      {children}
    </label>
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

/** 「删除」分区：左边说清后果，右边按钮。 */
export function DeleteRow({
  consequence,
  label,
  disabled,
  onDelete
}: {
  consequence: string
  label: string
  disabled?: boolean
  onDelete: () => void
}): React.ReactElement {
  return (
    <div className="flex items-center gap-4 py-2.5">
      <p className="min-w-0 flex-1 text-aux text-ink-fg-2">{consequence}</p>
      <Button
        type="button"
        variant="outline"
        className="text-fail hover:text-fail"
        disabled={disabled}
        onClick={onDelete}
      >
        {label}
      </Button>
    </div>
  )
}

/** 带校验说明的设置行。 */
export function SettingRow({
  id,
  label,
  hint,
  error,
  children
}: {
  id?: string
  label: string
  hint?: React.ReactNode
  /** 这一行没通过校验的原因，显示在行下面。 */
  error?: string
  /** 右侧控件。自带 aria-label（本行的 label 不绑 htmlFor，控件多为非原生元素）。 */
  children: React.ReactNode
}): React.ReactElement {
  return (
    <div id={id}>
      <Row label={label} helper={hint}>
        {children}
      </Row>
      {error && (
        <div className="-mt-1.5 pb-2.5">
          <FieldError id={`${id}-error`} message={error} />
        </div>
      )}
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
    <Input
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
      className="w-24 tabular-nums"
    />
  )
}

export function SwitchRow({
  label,
  hint,
  on,
  onChange,
  disabled,
  status
}: {
  label: string
  hint?: string
  on: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
  /** 拨了就存的开关在这里显示保存状态。 */
  status?: React.ReactNode
}): React.ReactElement {
  return (
    <Row label={label} helper={hint} status={status}>
      <Switch checked={on} aria-label={label} disabled={disabled} onCheckedChange={onChange} />
    </Row>
  )
}

/** 模型一律写成「主力」和「失败时回退」两行。两个下拉由各表单自带：各家的哨兵值映射到
 *  不同的存储字段，不在这里归一。 */
export function ModelRows({
  primary,
  fallback
}: {
  primary: React.ReactNode
  /** 缺省 = 该成员没有行级回退链（报告 / 搜索 / 自定义），只有主力一行。 */
  fallback?: React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <>
      <Row label={t('agentSettings.model.primary')}>{primary}</Row>
      {fallback && (
        <Row label={t('agentSettings.model.fallback')} helper={t('agentSettings.model.note')}>
          {fallback}
        </Row>
      )}
    </>
  )
}

const HOURS = Array.from({ length: 24 }, (_, h) => ({
  value: String(h),
  label: `${String(h).padStart(2, '0')}:00`
}))

export function DailyHourSchedule({
  id,
  hint,
  error,
  hour,
  onHourChange
}: {
  id?: string
  hint: string
  error?: string
  hour: number
  onHourChange: (h: number) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const label = t('agentSettings.when.dailyHourLabel')
  return (
    <SettingRow
      id={id}
      error={error}
      label={label}
      hint={
        <>
          <span className="block">{hint}</span>
          <span className="block">{t('agentSettings.when.dailyHourOnly')}</span>
        </>
      }
    >
      <SettingSelect
        value={String(hour)}
        options={HOURS}
        ariaLabel={label}
        onChange={(next) => onHourChange(Number(next))}
        className="min-w-[88px] tabular-nums"
      />
    </SettingRow>
  )
}
