// @vitest-environment happy-dom
//
// 设置-AI 锚点清单的一致性闸（08-01 PR4 · T2 lane）。
//
// 为什么需要闸：SectionAnchorNav 会把「目标元素不存在」的条目**静默过滤掉** —— 这是它
// 处理 flag 门控区块的正确行为，代价是「id 打错 / 新增区块忘了列进 items」这两类错误
// **不会报错**，只会安静地少一行导航。两条断言各钉一种：
//   1. id 值唯一 —— 撞车 = 两个 wrapper 同 DOM id，跳转落到先出现的那个（错的区块）。
//   2. items 的 id 集合 ≡ AI_TAB_ANCHOR_IDS 的值集合 —— 少列 = 导航缺一行；多列 =
//      一条永远被过滤的死条目。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

import { AdvancedDisclosure } from '../../src/shared/components/settings/parts/AdvancedDisclosure'
import {
  AI_TAB_ANCHOR_IDS,
  scrollToAnchorWhenReady,
  useAiTabAnchorItems
} from '../../src/shared/components/settings/aiTabAnchors'

describe('aiTabAnchors', () => {
  test('锚点 id 两两不重复', () => {
    const values = Object.values(AI_TAB_ANCHOR_IDS)
    expect(new Set(values).size).toBe(values.length)
  })

  test('items 的 id 集合与 AI_TAB_ANCHOR_IDS 完全一致', () => {
    const { result } = renderHook(() => useAiTabAnchorItems())
    const itemIds = result.current.map((it) => it.id)
    expect(new Set(itemIds).size).toBe(itemIds.length)
    expect([...itemIds].sort()).toEqual([...Object.values(AI_TAB_ANCHOR_IDS)].sort())
  })

  test('每个 item 都有非空 label（i18n key 缺失 → 导航渲染空条目）', () => {
    const { result } = renderHook(() => useAiTabAnchorItems())
    for (const item of result.current) {
      expect(item.label.length).toBeGreaterThan(0)
    }
  })
})

describe('scrollToAnchorWhenReady', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })
  const spyScroll = () =>
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => undefined)

  test('滚到目标并聚焦、高亮 1.2 秒；减弱动态效果时不平滑滚动', async () => {
    const scroll = spyScroll()
    render(<section id="target">内容</section>)
    const target = document.getElementById('target')!
    scrollToAnchorWhenReady('target')
    await waitFor(() => expect(document.activeElement).toBe(target))
    expect(scroll).toHaveBeenCalledWith({ behavior: 'auto', block: 'start' })
    expect(target.hasAttribute('data-anchor-flash')).toBe(true)
    await waitFor(() => expect(target.hasAttribute('data-anchor-flash')).toBe(false), {
      timeout: 2000
    })
    // 焦点离开后恢复原样，不留多余的可聚焦容器。
    target.blur()
    expect(target.hasAttribute('tabindex')).toBe(false)
  })

  test('目标在收起的高级设置里：先展开再跳过去', async () => {
    const scroll = spyScroll()
    render(
      <AdvancedDisclosure label="高级">
        <div id="inside">日志级别</div>
      </AdvancedDisclosure>
    )
    const toggle = screen.getByRole('button', { name: /高级/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    scrollToAnchorWhenReady('inside')
    await waitFor(() => expect(scroll).toHaveBeenCalled())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => expect(document.activeElement?.id).toBe('inside'))
    // 跳转不会把它锁在展开状态。
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })

  test('连着跳两次，只落在后一个', async () => {
    const scroll = spyScroll()
    render(
      <>
        <div id="first" />
        <div id="second" />
      </>
    )
    scrollToAnchorWhenReady('first')
    scrollToAnchorWhenReady('second')
    await waitFor(() => expect(document.activeElement?.id).toBe('second'))
    expect(scroll).toHaveBeenCalledTimes(1)
  })
})
