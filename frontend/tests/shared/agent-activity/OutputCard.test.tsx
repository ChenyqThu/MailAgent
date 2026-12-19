// @vitest-environment happy-dom
//
// 产出卡片：按纯文本渲染；传了 onOpen 才可点。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { SharedMotionContext, defaultMotionEnv } from '@shared/agent-activity/motion-env'
import { OutputCard } from '@shared/agent-activity/OutputCard'
import type { ActivityOutput } from '@shared/agent-activity/types'

afterEach(cleanup)

const output: ActivityOutput = { id: 'o1', kind: 'doc', title: '周四评审材料', meta: '3 页' }

function renderCard(ui: React.ReactNode): ReturnType<typeof render> {
  return render(
    <SharedMotionContext.Provider value={defaultMotionEnv(true)}>{ui}</SharedMotionContext.Provider>
  )
}

describe('OutputCard', () => {
  test('显示标题和补充说明；不传 onOpen 时不可点', () => {
    renderCard(<OutputCard output={output} />)
    expect(screen.getByText('周四评审材料')).toBeTruthy()
    expect(screen.getByText('3 页')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  test('没有 meta 时不留空行', () => {
    const { container } = renderCard(<OutputCard output={{ ...output, meta: undefined }} />)
    expect(container.querySelectorAll('span.block')).toHaveLength(1)
  })

  test('传了 onOpen：点击把产出交回', () => {
    const onOpen = vi.fn()
    renderCard(<OutputCard output={output} onOpen={onOpen} />)
    fireEvent.click(screen.getByRole('button'))
    expect(onOpen).toHaveBeenCalledWith(output)
  })

  test('标题和说明按纯文本显示，不解析 HTML', () => {
    const hostile = { ...output, title: '<b>粗体</b>', meta: '<img src=x onerror=alert(1)>' }
    const { container } = renderCard(<OutputCard output={hostile} />)
    expect(screen.getByText('<b>粗体</b>')).toBeTruthy()
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy()
    expect(container.querySelector('b')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
  })
})
