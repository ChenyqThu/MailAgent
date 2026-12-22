// @vitest-environment happy-dom
//
// 事项页单键给任务里的决定区让路（阶段 1B 契约 5.3）：只在焦点在决定区里、且按的是它自己的键时让路；
// 焦点在别处或不在任何元素上（body）时键归事项页；N、/ 这类决定区没有的键照常响应。

import { createRef } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'

import { DECISION_ATTR } from '@shared/components/matters/assistant/decisionRegion'
import { useMatterShortcuts } from '@shared/components/matters/useMatterShortcuts'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'

const handlers = { onNavigate: vi.fn(), onCreate: vi.fn(), onSearch: vi.fn() }
const deckJ = vi.fn(() => true)

const root = createRef<HTMLDivElement>()

/** 决定区自己的 J，绑在自己的区域上。作为子组件先于事项页的单键注册，和真实页面一样 */
function DeckKeys(): null {
  useKeymapShortcut('decisionsNext', deckJ, { root })
  return null
}

function Harness({ deck }: { deck: boolean }): React.JSX.Element {
  useMatterShortcuts({ enabled: true, ...handlers })
  return (
    <>
      {deck ? (
        <div ref={root} {...{ [DECISION_ATTR]: 'proposal:1' }} tabIndex={-1}>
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

test('焦点在决定区里按 J：归决定区，事项页不响应', () => {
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

test('焦点不在任何元素上（body）按 J：也是事项页的下一条，不归决定区', () => {
  render(<Harness deck />)
  fireEvent.keyDown(document.body, { key: 'j' })
  expect(handlers.onNavigate).toHaveBeenCalledWith(1)
  expect(deckJ).not.toHaveBeenCalled()
})

test('决定区不在屏上：J 归事项页', () => {
  render(<Harness deck={false} />)
  fireEvent.keyDown(document.body, { key: 'j' })
  expect(handlers.onNavigate).toHaveBeenCalledWith(1)
})

test('决定区没有的键（N、/）照常响应，焦点在决定区里也一样', () => {
  const { getByText } = render(<Harness deck />)
  fireEvent.keyDown(document.body, { key: 'n' })
  fireEvent.keyDown(getByText('牌'), { key: '/' })
  expect(handlers.onCreate).toHaveBeenCalledTimes(1)
  expect(handlers.onSearch).toHaveBeenCalledTimes(1)
})
