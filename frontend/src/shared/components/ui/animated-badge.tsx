import { AlertTriangle, Check, Circle, Clock3, LoaderCircle, X, type LucideIcon } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { ComponentPropsWithoutRef, ReactNode } from 'react'

import { cn } from '@shared/lib/cn'
import { SPRING_SWAP } from '@shared/lib/motion-tokens'

export type AnimatedBadgeStatus =
  | 'neutral'
  | 'info'
  | 'success'
  | 'warning'
  | 'danger'
  | 'loading'

export interface AnimatedBadgeProps extends Omit<ComponentPropsWithoutRef<'span'>, 'children'> {
  status?: AnimatedBadgeStatus
  children: ReactNode
  pulse?: boolean
  contentKey?: string | number
}

const STATUS_CLASS: Record<AnimatedBadgeStatus, string> = {
  neutral: 'text-ink-fg-2',
  info: 'text-ink-fg-2',
  success: 'text-ink-fg-2',
  warning: 'text-warn',
  danger: 'text-fail',
  loading: 'text-ink-fg-2'
}

const ICONS: Record<AnimatedBadgeStatus, LucideIcon> = {
  neutral: Circle,
  info: Clock3,
  success: Check,
  warning: AlertTriangle,
  danger: X,
  loading: LoaderCircle
}

export function AnimatedBadge({
  status = 'neutral',
  children,
  pulse = false,
  contentKey,
  className,
  ...props
}: AnimatedBadgeProps): React.ReactElement {
  const reduceMotion = useReducedMotion()
  const Icon = ICONS[status]
  const key = contentKey ?? status

  return (
    <span
      {...props}
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap text-aux leading-none',
        STATUS_CLASS[status],
        className
      )}
    >
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={`icon-${key}`}
          aria-hidden
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 5, scale: 0.8 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -5, scale: 0.8 }}
          transition={reduceMotion ? { duration: 0 } : SPRING_SWAP}
          className="inline-flex"
        >
          <Icon
            className={cn(
              'size-3.5',
              pulse && 'animate-pulse',
              status === 'loading' && 'animate-spin',
              'motion-reduce:animate-none'
            )}
          />
        </motion.span>
      </AnimatePresence>
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={`text-${key}`}
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 5 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -5 }}
          transition={reduceMotion ? { duration: 0 } : SPRING_SWAP}
        >
          {children}
        </motion.span>
      </AnimatePresence>
    </span>
  )
}
