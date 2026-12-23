// 成员设置里占一整行的字段：标题、说明，下面是输入框。左标题右控件的短字段用 SettingRow。
import { FieldError } from '@shared/components/settings/parts/FieldError'

export function Field({
  id,
  label,
  hint,
  trailing,
  error,
  children
}: {
  id?: string
  label: string
  hint?: string
  /** 标题右侧的切换或状态。 */
  trailing?: React.ReactNode
  /** 这个字段没通过校验的原因，显示在控件下面。 */
  error?: string
  children: React.ReactNode
}): React.ReactElement {
  return (
    <div id={id} className="py-2.5">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 text-body text-ink-fg">{label}</div>
        {trailing && <div className="shrink-0">{trailing}</div>}
      </div>
      {hint && <p className="text-aux text-ink-fg-2">{hint}</p>}
      <div className="mt-2">{children}</div>
      <FieldError id={`${id}-error`} message={error ?? null} />
    </div>
  )
}
