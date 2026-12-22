import type { InputHTMLAttributes } from 'react'
import { useTranslation } from 'react-i18next'

import { SearchIcon, X } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { cn } from '@shared/lib/cn'

export interface TeamsSearchInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange'
> {
  value: string
  onValueChange: (value: string) => void
}

/** 会话页里的搜索框。浏览器自带的清空按钮藏起来，只留自己的。`className` 加在外层。 */
export function TeamsSearchInput({
  value,
  onValueChange,
  type = 'search',
  className,
  ...props
}: TeamsSearchInputProps): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className={cn('relative', className)}>
      <SearchIcon
        size={14}
        active={false}
        className="pointer-events-none absolute inset-y-0 left-2.5 my-auto text-ink-fg-2"
      />
      <Input
        type={type}
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        className="pl-8 pr-8 [&::-webkit-search-cancel-button]:hidden"
        {...props}
      />
      {value && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t('teams.search.clear')}
          onClick={() => onValueChange('')}
          className="absolute inset-y-0 right-1 my-auto size-6 px-0 text-ink-fg-2 [&_svg]:size-3.5"
        >
          <X aria-hidden />
        </Button>
      )}
    </div>
  )
}
