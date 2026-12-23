// 设置行里的下拉：从一组固定选项里选一个。宽度跟着当前选项走，靠右对齐。

import * as React from 'react'

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import { cn } from '@shared/lib/cn'

interface SettingSelectProps<T extends string> {
  /** 还没读到时传空串，下拉显示为空。选项的值不能是空串。 */
  value: T | ''
  options: readonly { value: T; label: React.ReactNode }[]
  onChange: (next: T) => void
  ariaLabel?: string
  id?: string
  disabled?: boolean
  className?: string
}

export function SettingSelect<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  id,
  disabled,
  className
}: SettingSelectProps<T>): React.ReactElement {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as T)} disabled={disabled}>
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        className={cn('w-auto min-w-[120px] max-w-[340px]', className)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
