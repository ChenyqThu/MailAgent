import { Button } from '@shared/components/ui/button'
import { cn } from '@shared/lib/cn'

/** 左列里的一行。尺寸和选中样式与其他主菜单的左列行一致。 */
export function NavButton({
  selected,
  className,
  ...props
}: React.ComponentProps<typeof Button> & { selected: boolean }): React.ReactElement {
  return (
    <Button
      type="button"
      variant="ghost"
      aria-current={selected ? 'page' : undefined}
      className={cn(
        'relative h-[30px] w-full justify-start px-2 text-left text-body font-normal [&_svg]:size-[15px]',
        className,
        selected &&
          'row-selected acc-select font-medium text-ink-fg hover:bg-[var(--sel-wash)] active:bg-[var(--sel-wash)]'
      )}
      {...props}
    />
  )
}
