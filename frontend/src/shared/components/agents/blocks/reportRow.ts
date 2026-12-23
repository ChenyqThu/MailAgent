import { cn } from '@shared/lib/cn'

/** 报告正文里可点的一行（邮件、事项、建议、Teams 会话）：细线分隔，悬停底色向两侧多出 8px。 */
export const REPORT_ROW = cn(
  'relative -mx-2 flex gap-3 rounded-[var(--r-tag)] px-2 py-2.5 text-left',
  'transition-colors duration-fast hover:bg-ink-fg/[0.04]',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70',
  'after:absolute after:inset-x-2 after:bottom-0 after:h-px after:bg-[var(--hairline)] last:after:hidden'
)

/** 正文里小节和内容块的标题。 */
export const BLOCK_TITLE = 'text-aux font-semibold text-ink-fg-2'
