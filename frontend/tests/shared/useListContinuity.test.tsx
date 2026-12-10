// @vitest-environment happy-dom

import { describe, expect, test, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

import { pickNeighbor, useListContinuity } from '@shared/hooks/useListContinuity'

describe('pickNeighbor', () => {
  test('takes the next surviving item, then the nearest previous one, then nothing', () => {
    expect(pickNeighbor([1, 2, 3, 4], [1, 3, 4], 2)).toBe(3)
    expect(pickNeighbor([1, 2, 3, 4], [1, 4], 2)).toBe(4)
    expect(pickNeighbor([1, 2, 3, 4], [1, 2], 4)).toBe(2)
    expect(pickNeighbor([1], [], 1)).toBeNull()
    expect(pickNeighbor([1, 2], [1], 9)).toBeNull()
  })
})

interface Props {
  ids: number[]
  selectedId: number | null
  resetKey?: string
  enabled?: boolean
}

function setup(initialProps: Props): {
  onSelect: ReturnType<typeof vi.fn>
  scrollTo: ReturnType<typeof vi.fn>
  rerender: (props: Props) => void
} {
  const onSelect = vi.fn()
  const scrollTo = vi.fn()
  const { rerender } = renderHook(
    (props: Props) => useListContinuity({ ...props, onSelect, scrollTo }),
    { initialProps }
  )
  return { onSelect, scrollTo, rerender }
}

describe('useListContinuity', () => {
  test('moves the selection once when the selected item leaves the list', () => {
    const { onSelect, rerender } = setup({ ids: [1, 2, 3], selectedId: 2 })
    rerender({ ids: [1, 3], selectedId: 2 })
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(3)
    rerender({ ids: [1, 3], selectedId: 3 })
    expect(onSelect).toHaveBeenCalledTimes(1)
  })

  test('leaves the selection alone when another item leaves, or the view changes', () => {
    const { onSelect, rerender } = setup({ ids: [1, 2, 3], selectedId: 2, resetKey: 'inbox' })
    rerender({ ids: [2, 3], selectedId: 2, resetKey: 'inbox' })
    rerender({ ids: [7, 8], selectedId: 2, resetKey: 'sent' })
    expect(onSelect).not.toHaveBeenCalled()
  })

  test('a new view that still shows the previous rows while loading is not a removal', () => {
    const inbox = [1, 2, 3]
    const { onSelect, rerender } = setup({ ids: inbox, selectedId: 2, resetKey: 'inbox' })
    rerender({ ids: inbox, selectedId: 2, resetKey: 'sent' })
    rerender({ ids: [7, 8], selectedId: 2, resetKey: 'sent' })
    expect(onSelect).not.toHaveBeenCalled()
  })

  test('a loading gap does not count as the list being emptied', () => {
    const { onSelect, rerender } = setup({ ids: [1, 2, 3], selectedId: 2 })
    rerender({ ids: [], selectedId: 2, enabled: false })
    expect(onSelect).not.toHaveBeenCalled()
    rerender({ ids: [1, 3], selectedId: 2 })
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(3)
  })

  test('scrolls once per selection, waiting for the row to appear', () => {
    const { scrollTo, rerender } = setup({ ids: [1, 2], selectedId: 5 })
    expect(scrollTo).not.toHaveBeenCalled()
    rerender({ ids: [1, 2, 5], selectedId: 5 })
    rerender({ ids: [2, 5], selectedId: 5 })
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(5)
    rerender({ ids: [2, 5], selectedId: 2 })
    expect(scrollTo).toHaveBeenLastCalledWith(2)
  })
})
