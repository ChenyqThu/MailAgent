// 任务里「要你决定」的那一块：问题或改动摘要、选项、自己写、放一边；答完以后换成一句结果和撤销。
//
// 事项页上能出现的卡只有读模型给的几种，没有对外草稿和逐项勾选，所以不画待确认那一拍
// （对外选项没有出口，选择器已经不给）。所有来自卡片的字符串都按纯文本渲染。

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { Kbd } from '@shared/components/ui/Kbd'
import { optionLabel, useTextCtx } from '@shared/decisions/deckText'
import { useDeckKeyboardClaim } from '@shared/decisions/keyboardClaim'
import { orderedOptions, primaryOption } from '@shared/decisions/selectors'
import { DECK_EXIT_IDS } from '@shared/decisions/store'
import type { DecisionDeckStore, DeckEntry, DeckState } from '@shared/decisions/types'
import { useDeckKeys } from '@shared/decisions/useDeckKeys'
import { cn } from '@shared/lib/cn'

import { isEscapeKey } from '../matterKeys'
import { DECISION_ATTR, focusDecision } from './decisionRegion'
import { decisionLines } from './matterDecisionRows'
import type { RowDecision } from './useMatterDecisions'

export function MatterDecision({
  store,
  state,
  decision,
  titled,
  onClose
}: {
  store: DecisionDeckStore
  state: DeckState
  decision: RowDecision
  /** 单独成行的卡，行标题已经是主句 */
  titled: boolean
  onClose(): void
}): React.ReactElement {
  const { card, entry, answered } = decision
  const rootRef = useRef<HTMLDivElement>(null)
  const [focused, setFocused] = useState(false)
  const claimed = useDeckKeyboardClaim(focused)
  useDeckKeys(store, claimed, rootRef, entry !== null && state.queue[0]?.key === entry.key)
  const { lead, rest } = decisionLines(card)

  return (
    <div
      ref={rootRef}
      {...{ [DECISION_ATTR]: card.id }}
      role="group"
      aria-label={lead}
      tabIndex={-1}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
      }}
      onKeyDown={(event) => {
        // 一次退一层：输入框先交回焦点，再收起这一行。
        if (!isEscapeKey(event)) return
        event.preventDefault()
        event.stopPropagation()
        if (event.target instanceof HTMLInputElement) focusDecision(card.id)
        else onClose()
      }}
      className="space-y-2.5 rounded-[var(--r-ctl)] pb-3 pl-10 pr-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/40"
    >
      {entry ? (
        <>
          {!titled || rest.length > 0 ? (
            <div className="space-y-1">
              {!titled ? (
                <p className="whitespace-pre-line break-words text-body text-ink-fg">{lead}</p>
              ) : null}
              {rest.map((line, index) => (
                <p key={index} className="break-words text-aux text-ink-fg-2">
                  {line}
                </p>
              ))}
            </div>
          ) : null}
          <DecisionActions store={store} state={state} entry={entry} />
        </>
      ) : answered ? (
        <p role="status" className="flex items-center gap-2 text-aux text-ink-fg-2">
          <span className="min-w-0 truncate">{answered.text}</span>
          {answered.run ? <UndoButton onClick={answered.run} /> : null}
        </p>
      ) : null}
    </div>
  )
}

function UndoButton({ onClick }: { onClick(): void }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--r-ctl)] font-medium text-coral underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
    >
      {t('decisions.deck.undo.undo')}
      <Kbd shortcut="decisionsUndo" />
    </button>
  )
}

function DecisionActions({
  store,
  state,
  entry
}: {
  store: DecisionDeckStore
  state: DeckState
  entry: DeckEntry
}): React.ReactElement {
  const { t } = useTranslation()
  const ctx = useTextCtx()
  const { card } = entry
  const [note, setNote] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const options = orderedOptions(card, store.actions)
  const primary = primaryOption(card, store.actions)
  const busy = Boolean(state.rejudging[entry.key])

  // E：状态机进入编辑，焦点到输入框
  const writing = state.editing?.key === entry.key
  useEffect(() => {
    if (writing) inputRef.current?.focus({ preventScroll: true })
  }, [writing])

  // 状态机只认前牌；点的是这一行，先确保它在最前
  const choose = (optionId: string): void => {
    store.promote(card.id)
    store.choose(optionId, { via: 'click' })
  }

  return (
    <>
      {card.stale ? <p className="text-aux text-warn">{card.stale.reason}</p> : null}
      <div className="-ml-0.5 flex flex-wrap items-center gap-1.5">
        {options.map((option, index) => {
          const main = option === primary
          return (
            <HoverTip
              key={option.id}
              asChild
              text={t('matters.decision.pressKey', { key: index + 1 })}
              shortcut={main ? 'decisionsPrimary' : undefined}
            >
              <Button
                type="button"
                size="sm"
                variant={
                  main
                    ? 'default'
                    : option.tone === 'default' && option.role !== 'later'
                      ? 'secondary'
                      : 'ghost'
                }
                data-option={option.id}
                disabled={busy}
                onClick={() => choose(option.id)}
                className={cn('h-8 px-3 text-aux', option.tone === 'danger' && 'text-fail')}
              >
                {optionLabel(ctx, option.label, option.id)}
              </Button>
            </HoverTip>
          )
        })}
        {/* 卡片自己带「稍后」「改期」的，放一边就是那一个 */}
        {options.some((option) => option.role === 'later') ? null : (
          <HoverTip asChild shortcut="decisionsAside">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-option={DECK_EXIT_IDS.later}
              disabled={busy}
              onClick={() => choose(DECK_EXIT_IDS.later)}
              className="h-8 px-3 text-aux"
            >
              {t('decisions.deck.exit.later')}
            </Button>
          </HoverTip>
        )}
      </div>
      {card.freeText ? (
        <Input
          ref={inputRef}
          value={note}
          disabled={busy}
          onChange={(event) => setNote(event.target.value)}
          onFocus={() => {
            if (writing) return
            store.promote(card.id)
            store.setEditing('note')
          }}
          onBlur={() => store.setEditing(null)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            store.submitNote(note)
          }}
          placeholder={t('decisions.deck.card.placeholderNote')}
          aria-label={t('decisions.deck.card.freeInput')}
        />
      ) : null}
    </>
  )
}
