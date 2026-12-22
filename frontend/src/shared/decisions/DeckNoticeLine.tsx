// 牌堆刚发生了什么的一句话（已撤回、没发出去……）。牌堆自己的顶部用它；今日页不画牌堆顶部，
// 放在「需要我」的标题行里。

import { SwapLine, type SwapTone } from '@shared/agent-activity'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'

import { type TextCtx, noticeText } from './deckText'
import type { DeckNotice } from './types'

const NOTICE_TONE: Record<DeckNotice['tone'], SwapTone> = {
  info: 'default',
  ok: 'strong',
  warn: 'warn'
}

export function DeckNoticeLine({
  ctx,
  notice
}: {
  ctx: TextCtx
  notice: DeckNotice | null
}): React.JSX.Element {
  const micro = useCjkMonoSwap('text-micro')
  return (
    <div
      className="relative ml-auto flex min-w-0 flex-1 justify-end overflow-hidden"
      aria-live="polite"
    >
      {notice ? (
        <span data-deck-notice={notice.code} className="min-w-0 max-w-full">
          <SwapLine
            text={noticeText(ctx, notice)}
            tone={NOTICE_TONE[notice.tone]}
            align="right"
            rise={6}
            textClassName={micro}
          />
        </span>
      ) : null}
    </div>
  )
}
