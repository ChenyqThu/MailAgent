// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'

import { useDeckEvents, useDeckState } from '../../../src/shared/decisions/useDeckStore'
import type { DeckEvent } from '../../../src/shared/decisions/types'
import { card, makeActions, makeDeck } from './deckHarness'

afterEach(cleanup)

describe('useDeckState、useDeckEvents', () => {
  test('状态变化触发重新渲染；事件交给最新的 handler', () => {
    const { deck } = makeDeck([card('a'), card('b')], makeActions())
    const seen: string[] = []
    const { result, rerender } = renderHook(
      ({ tag }) => {
        useDeckEvents(deck, (e: DeckEvent) => seen.push(`${tag}:${e.type}`))
        return useDeckState(deck)
      },
      { initialProps: { tag: 'one' } }
    )
    expect(result.current.queue[0]!.card.id).toBe('a')
    act(() => deck.next())
    expect(result.current.queue[0]!.card.id).toBe('b')
    rerender({ tag: 'two' })
    act(() => deck.next())
    expect(seen).toEqual(['one:cycle', 'two:cycle'])
  })
})
