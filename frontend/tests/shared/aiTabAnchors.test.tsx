// @vitest-environment happy-dom
//
// 设置锚点：id 不能重复（撞车时跳转落到先出现的那个，而且不报错），以及跳过去的动作。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { AdvancedDisclosure } from '../../src/shared/components/settings/parts/AdvancedDisclosure'
import { scrollToAnchorWhenReady } from '../../src/shared/components/settings/aiTabAnchors'
import { AI_TAB_ANCHOR_IDS, SETTINGS_ANCHORS } from '../../src/shared/lib/settingsTabs'

describe('aiTabAnchors', () => {
  test('锚点 id 两两不重复', () => {
    const values = [...Object.values(AI_TAB_ANCHOR_IDS), ...Object.values(SETTINGS_ANCHORS)]
    expect(new Set(values).size).toBe(values.length)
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
