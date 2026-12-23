// 日程表单里的下拉：ui/select 加上在表单里要的层级和按键让位。

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import { matchesKeymap } from '@shared/hooks/useKeymapShortcut'

interface Props<T extends string> {
  id?: string
  value: T
  onChange: (next: T) => void
  options: ReadonlyArray<{ value: T; label: string }>
  disabled?: boolean
  className?: string
  'aria-label'?: string
}

export function FormSelect<T extends string>({
  value,
  onChange,
  options,
  ...trigger
}: Props<T>): React.ReactElement {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as T)} disabled={trigger.disabled}>
      <SelectTrigger
        {...trigger}
        onKeyDown={(e) => {
          // ⌘↩ 是保存整张表单，不是展开下拉。
          if (matchesKeymap(e, 'calSubmitEvent')) e.preventDefault()
        }}
      >
        <SelectValue />
      </SelectTrigger>
      {/* 表单遮罩是 100。 */}
      <SelectContent className="z-[110]">
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
