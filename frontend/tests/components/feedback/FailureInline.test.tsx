// @vitest-environment happy-dom
//
// 行内失败：哪一步没成、原因和下一步、可选的「重试」和其他补救动作；原始报错只在「复制详情」里。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'
import { FailureInline } from '@shared/components/feedback/FailureInline'
import { CardFailure } from '@shared/assistant/tools/_cardShell'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function apiError(message: string, code?: string, httpStatus?: number): Error {
  return Object.assign(new Error(message), { code, httpStatus })
}

describe('FailureInline', () => {
  test('正文是原因和下一步；错误码和原文不上界面，只进「复制详情」', async () => {
    const copied: string[] = []
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: { writeText: (text: string) => Promise.resolve(void copied.push(text)) }
    })
    const { container } = render(
      <FailureInline
        title="没能读取会议邀请"
        error={apiError('connect ECONNREFUSED 127.0.0.1:8200', 'E_NETWORK')}
      />
    )
    expect(screen.getByText('没能读取会议邀请')).toBeTruthy()
    expect(screen.getByText(i18n.t('errors.network'))).toBeTruthy()
    expect(container.textContent).not.toContain('ECONNREFUSED')
    expect(container.textContent).not.toContain('E_NETWORK')
    expect(container.innerHTML).not.toContain('ECONNREFUSED')

    fireEvent.click(screen.getByRole('button', { name: '复制详情' }))
    await waitFor(() => expect(copied).toHaveLength(1))
    expect(copied[0]).toContain('E_NETWORK')
    expect(copied[0]).toContain('ECONNREFUSED')
  })

  test('described 给了就照它说（领域自己的原因），没有详情时不出「复制详情」', () => {
    render(
      <FailureInline
        title="没能保存 Agent"
        described={{ kind: 'conflict', message: '这个 ID 已经被别的 Agent 用了。', details: '' }}
      />
    )
    expect(screen.getByText('这个 ID 已经被别的 Agent 用了。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '复制详情' })).toBeNull()
  })

  test('onRetry：给「重试」；重试进行中按钮转圈、再点无效', () => {
    const onRetry = vi.fn()
    const { rerender } = render(
      <FailureInline title="没能发送" error={apiError('x', 'E_UPSTREAM')} onRetry={onRetry} />
    )
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(onRetry).toHaveBeenCalledTimes(1)

    rerender(
      <FailureInline
        title="没能发送"
        error={apiError('x', 'E_UPSTREAM')}
        onRetry={onRetry}
        retrying
      />
    )
    const retry = screen.getByRole('button', { name: '重试' })
    expect(retry.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(retry)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  test('不传 onRetry 就没有「重试」；action 槽放其他补救动作', () => {
    render(
      <FailureInline
        title="没能连接"
        error={apiError('x', 'E_UPSTREAM')}
        action={<button type="button">去设置</button>}
      />
    )
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    expect(screen.getByRole('button', { name: '去设置' })).toBeTruthy()
  })

  test('对话卡片里的 CardFailure 就是它', () => {
    expect(CardFailure).toBe(FailureInline)
  })
})
