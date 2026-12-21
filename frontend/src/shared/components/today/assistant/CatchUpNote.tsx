// 补课入口：离开一阵回来后，一行「离开期间的 N 件新事」和两个按钮（阶段 5 契约 3.8）。
//
// 只显示件数和本地文案，不显示任何卡片内容。数据读不出来、没有补课时整行不出现。
// 「逐张看」只把焦点交给调用方，不标记已看；「知道了」才调接口。数据到达时不抢焦点。

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { motion } from 'motion/react'
import { useTranslation } from 'react-i18next'

import { getAmbient, markCatchUpSeen, type AmbientData } from '@shared/api/assistant'
import { Button } from '@shared/components/ui/button'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { cn } from '@shared/lib/cn'
import { DUR, EASE_OUT } from '@shared/lib/motion-tokens'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'

const AMBIENT_KEY = [...qk.assistant.all(), 'ambient'] as const
const AMBIENT_STALE_MS = 30_000

export function CatchUpNote({
  onReview,
  className
}: {
  /** 把焦点移进调用方所在界面的牌堆 */
  onReview: () => void
  className?: string
}): React.ReactElement | null {
  const { t } = useTranslation()
  const client = useQueryClient()
  const reduceMotion = useReducedMotion()
  // query-optional: 补课是附加信息，读不出来就不显示
  const ambientQuery = useQuery({
    queryKey: AMBIENT_KEY,
    queryFn: () => getAmbient(),
    staleTime: AMBIENT_STALE_MS,
    refetchOnWindowFocus: true
  })
  const seen = useMutation({
    mutationFn: () => markCatchUpSeen(),
    onSuccess: () => {
      client.setQueryData<AmbientData>(AMBIENT_KEY, (cur) =>
        cur ? { ...cur, catch_up: null } : cur
      )
      void client.invalidateQueries({ queryKey: AMBIENT_KEY })
    },
    onError: (error) => toastFailure({ title: t('assistant.ambient.catchUp.seenFailed'), error, t })
  })

  const catchUp = ambientQuery.data?.catch_up
  if (catchUp === null || catchUp === undefined) return null

  return (
    <motion.div
      data-testid="catch-up-note"
      initial={reduceMotion ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={reduceMotion ? { duration: 0 } : { duration: DUR.base, ease: EASE_OUT }}
      className={cn(
        'flex items-center gap-2 rounded-[var(--r-ctl)] border border-ink-border bg-ink-1 px-3 py-2',
        className
      )}
    >
      <p role="status" className="min-w-0 flex-1 text-aux text-ink-fg-2">
        {t('assistant.ambient.catchUp.text', { count: catchUp.new_count })}
      </p>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="h-6 shrink-0 px-2"
        onClick={onReview}
      >
        {t('assistant.ambient.catchUp.review')}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-6 shrink-0 px-2"
        pending={seen.isPending}
        onClick={() => seen.mutate()}
      >
        {t('assistant.ambient.catchUp.dismiss')}
      </Button>
    </motion.div>
  )
}
