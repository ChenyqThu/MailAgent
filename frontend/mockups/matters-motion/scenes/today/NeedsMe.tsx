// 「需要我」：牌堆本身用共享的 DecisionDeck（不带它自己的头部和撤销条：
// 助手标记在页面顶部，撤销条贴在舞台底部）。这里只画区块标题、计数和一句最近的结果。

import { AnimatePresence, motion } from 'motion/react'

import { cn } from '@shared/lib/cn'

import { useKnobs, useLabMotion, useStageRef } from '../../lab'
import {
  type DecisionDeckStore,
  type DeckState,
  DecisionDeck,
  deckKnobs,
  noticeText,
  useTextCtx
} from '../deck/api'
import { CountSwap, ProgressCount } from '../rhythm/exports'
import type { PageNotice } from './store'

export function NeedsMeSection({
  deck,
  deckState,
  pageNotice
}: {
  deck: DecisionDeckStore
  deckState: DeckState
  pageNotice: PageNotice | null
}): React.JSX.Element {
  const m = useLabMotion()
  const dk = useKnobs(deckKnobs)
  const ctx = useTextCtx()
  const stageRef = useStageRef()
  const n = deckState.queue.length
  const deckNotice = deckState.notice
  const notice = pageNotice
    ? { key: `p${pageNotice.id}`, text: pageNotice.text, tone: pageNotice.tone }
    : deckNotice
      ? { key: `d${deckNotice.id}`, text: noticeText(ctx, deckNotice), tone: deckNotice.tone }
      : null
  return (
    <section aria-label="需要我" data-section="deck" className="td-section">
      <div className="mb-2 flex h-7 items-center gap-3">
        <h2 className="shrink-0 text-aux font-medium text-ink-fg">需要我</h2>
        <span className="shrink-0 text-micro text-ink-fg-2" data-deck-count={n}>
          {n === 0 ? (
            '没有事情在等'
          ) : deckState.handled === 0 ? (
            <>
              <CountSwap value={n} /> 张
            </>
          ) : (
            <ProgressCount done={deckState.handled} remaining={n} />
          )}
        </span>
        <div className="relative ml-auto grid min-w-0 flex-1 justify-items-end overflow-hidden text-micro">
          <AnimatePresence mode="popLayout" initial={false}>
            {notice ? (
              <motion.span
                key={notice.key}
                data-deck-notice=""
                className={cn(
                  'max-w-full truncate',
                  notice.tone === 'warn'
                    ? 'text-coral'
                    : notice.tone === 'ok'
                      ? 'text-ink-fg-1'
                      : 'text-ink-fg-2'
                )}
                initial={m.reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={m.reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
                transition={m.reduced ? m.fade : m.spring('swap')}
              >
                {notice.text}
              </motion.span>
            ) : null}
          </AnimatePresence>
        </div>
      </div>
      {/* 横向裁切：抛出的牌飞出 720 的一栏时不撑出横向滚动条。
          overflow-clip-margin 让牌在舞台可见范围内照常画出来（不在一栏边上被硬切），又不计入滚动宽度 */}
      <div className="-mx-6 overflow-x-clip px-6 [overflow-clip-margin:320px]">
        <DecisionDeck
          store={deck}
          density="full"
          width={720}
          header={false}
          undoTray={false}
          keyboardRoot={stageRef}
          tuning={dk}
        />
      </div>
    </section>
  )
}
