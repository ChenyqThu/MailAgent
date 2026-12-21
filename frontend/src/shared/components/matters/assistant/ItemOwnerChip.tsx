// 行动项行上的归属芯片：「我的」或「交给助手」，点一下切换（阶段 2 契约 5.3、10.3）。
// 只调归属接口：改成「交给助手」时服务端顺带派发一次，改回「我的」不取消正在跑的派发。

import { AnimatePresence, motion } from 'motion/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { setItemOwner } from '@shared/api/assistant'
import type { MatterItem } from '@shared/api/types/matter'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { cn } from '@shared/lib/cn'
import { SPRING_SWAP } from '@shared/lib/motion-tokens'
import { toastFailure } from '@shared/lib/toastFailure'

import { matterWriteErrorText } from '../matterWriteErrorText'
import { refreshMatter } from '../matterMutation'

export function ItemOwnerChip({
  matterId,
  item,
  blockedHint = null
}: {
  matterId: string
  item: MatterItem
  /** 被没完成的前置挡住时的说明；非空时不能交给助手 */
  blockedHint?: string | null
}): React.ReactElement | null {
  const { t } = useTranslation()
  const client = useQueryClient()
  const reduceMotion = useReducedMotion()
  const microCls = useCjkMonoSwap('text-micro')
  const toAgent = item.owner_kind !== 'agent'
  const ended = item.status === 'done' || item.status === 'canceled'

  const mutation = useMutation({
    mutationFn: () => setItemOwner(matterId, item.id, toAgent ? 'agent' : 'me'),
    onSuccess: (data) => {
      void refreshMatter(client, matterId)
      // 归属已经改了、派发没成功：单独说一声，否则这一行看起来像一切顺利
      if (data.dispatch_error_code) {
        toastFailure({
          title: t('matters.assistant.owner.dispatchFailed'),
          error: null,
          t,
          detail: null
        })
      }
    },
    onError: (error) =>
      toastFailure({
        title: t('matters.assistant.owner.failed'),
        error,
        t,
        detail: matterWriteErrorText(error, t)
      })
  })

  if (item.kind !== 'action') return null

  const blocked = toAgent && (ended || blockedHint !== null)
  const tip =
    toAgent && ended
      ? t('matters.assistant.owner.endedHint')
      : toAgent && blockedHint !== null
        ? blockedHint
        : toAgent
          ? t('matters.assistant.owner.toAgent')
          : t('matters.assistant.owner.toMine')
  const label = toAgent ? t('matters.assistant.owner.mine') : t('matters.assistant.owner.agent')
  const foundBy =
    item.found_by === 'triage'
      ? t('matters.assistant.owner.foundTriage')
      : item.found_by === 'quick_add'
        ? t('matters.assistant.owner.foundQuickAdd')
        : null

  return (
    <span data-testid="item-owner" className="inline-flex items-center gap-1.5">
      {foundBy !== null && (
        <span data-testid="item-owner-found-by" className={cn(microCls, 'text-ink-fg-3')}>
          {foundBy}
        </span>
      )}
      <HoverTip asChild text={tip}>
        <Button
          type="button"
          variant="outline"
          data-testid="item-owner-chip"
          data-owner={toAgent ? 'me' : 'agent'}
          // 用 aria-disabled 而不是原生 disabled：原生禁用的按钮收不到悬停，「为什么不能点」的说明就出不来
          aria-disabled={blocked || undefined}
          pending={mutation.isPending}
          onClick={() => {
            if (!blocked) mutation.mutate()
          }}
          className={cn(
            'h-auto gap-0 overflow-hidden aria-disabled:opacity-50 rounded-[var(--r-ctl)] px-2 py-0.5 font-normal',
            microCls,
            toAgent ? 'text-ink-fg-2' : 'text-ai'
          )}
        >
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span
              key={toAgent ? 'me' : 'agent'}
              initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
              transition={reduceMotion ? { duration: 0 } : SPRING_SWAP}
            >
              {label}
            </motion.span>
          </AnimatePresence>
        </Button>
      </HoverTip>
    </span>
  )
}
