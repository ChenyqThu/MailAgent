// @vitest-environment happy-dom
//
// 事项页单键给「需要我」牌堆让路（阶段 1B 契约 5.3）：只在焦点在牌堆里、且按的是牌堆自己的键时让路；
// 焦点在别处或不在任何元素上（body）时键归事项页；N、/ 这类牌堆没有的键照常响应。

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'

import { matterDeckRoot } from '@shared/components/matters/assistant/deckRoot'
import { useMatterShortcuts } from '@shared/components/matters/useMatterShortcuts'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'

const handlers = { onNavigate: vi.fn(), onCreate: vi.fn(), onSearch: vi.fn() }
const deckJ = vi.fn(() => true)

/** 牌堆自己的 J，绑在自己的区域上。作为子组件先于事项页的单键注册，和真实页面一样 */
function DeckKeys(): null {
  const ref = matterDeckRoot as React.RefObject<HTMLElement | null>
  useKeymapShortcut('decisionsNext', deckJ, { root: ref })
  return null
}

function Harness({ deck }: { deck: boolean }): React.JSX.Element {
  useMatterShortcuts({ enabled: true, ...handlers })
  return (
    <>
      {deck ? (
        <div ref={matterDeckRoot} tabIndex={-1}>
          <DeckKeys />
          <button type="button">牌</button>
        </div>
      ) : null}
      <button type="button" data-testid="list">
        清单
      </button>
    </>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetShortcutBus()
})
afterEach(cleanup)

test('焦点在牌堆里按 J：归牌堆，事项页不响应', () => {
  const { getByText } = render(<Harness deck />)
  fireEvent.keyDown(getByText('牌'), { key: 'j' })
  expect(handlers.onNavigate).not.toHaveBeenCalled()
  expect(deckJ).toHaveBeenCalledTimes(1)
})

test('焦点在清单上按 J：事项页的下一条', () => {
  const { getByTestId } = render(<Harness deck />)
  const list = getByTestId('list')
  list.focus()
  fireEvent.keyDown(list, { key: 'j' })
  expect(handlers.onNavigate).toHaveBeenCalledWith(1)
  expect(deckJ).not.toHaveBeenCalled()
})

test('焦点不在任何元素上（body）按 J：也是事项页的下一条，不归牌堆', () => {
  render(<Harness deck />)
  fireEvent.keyDown(document.body, { key: 'j' })
  expect(handlers.onNavigate).toHaveBeenCalledWith(1)
  expect(deckJ).not.toHaveBeenCalled()
})

test('牌堆不在屏上：J 归事项页', () => {
  render(<Harness deck={false} />)
  fireEvent.keyDown(document.body, { key: 'j' })
  expect(handlers.onNavigate).toHaveBeenCalledWith(1)
})

test('牌堆没有的键（N、/）照常响应，焦点在牌堆里也一样', () => {
  const { getByText } = render(<Harness deck />)
  fireEvent.keyDown(document.body, { key: 'n' })
  fireEvent.keyDown(getByText('牌'), { key: '/' })
  expect(handlers.onCreate).toHaveBeenCalledTimes(1)
  expect(handlers.onSearch).toHaveBeenCalledTimes(1)
})
