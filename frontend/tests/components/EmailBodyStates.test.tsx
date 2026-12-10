// @vitest-environment happy-dom
//
// 正文加载失败和没有正文时说明原因；图片预览开着时按 R 只旋转图片，不会同时打开回复。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { body } = vi.hoisted(() => ({ body: vi.fn() }))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ email: { body }, attachment: { readDataUrl: vi.fn() } })
}))

import i18n from '@shared/i18n'
import { EmailBodyFrame, ImageLightbox } from '@shared/components/email/EmailBodyFrame'

await i18n.changeLanguage('zh-CN')

const bodyData = (content: string): Record<string, unknown> => ({
  internal_id: 1,
  format: 'html',
  content,
  size_bytes: content.length,
  truncated: false,
  fetched_at: 1,
  fetched_source: 'davmail'
})

function renderFrame(onUserActivity?: () => void): HTMLElement {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <EmailBodyFrame internalId={1} attachments={[]} onUserActivity={onUserActivity} />
    </QueryClientProvider>
  ).container
}
afterEach(() => {
  cleanup()
  body.mockReset()
})

describe('正文', () => {
  test('加载失败：说明原因，重试后恢复', async () => {
    body.mockRejectedValueOnce(new Error('boom'))
    body.mockResolvedValue(bodyData(''))
    renderFrame()
    await screen.findByText('正文没能加载')
    expect(document.body.textContent).not.toContain('boom')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByText('这封邮件没有正文')
  })

  test('在正文里滚动会告诉外层（正文是 iframe，事件不冒泡）', async () => {
    body.mockResolvedValue(bodyData('<p>hi</p>'))
    const onUserActivity = vi.fn()
    const container = renderFrame(onUserActivity)
    const iframe = await vi.waitFor(() => {
      const el = container.querySelector('iframe')
      if (!el?.contentDocument) throw new Error('not ready')
      return el
    })
    iframe.dispatchEvent(new Event('load'))
    iframe.contentDocument?.dispatchEvent(new Event('wheel'))
    expect(onUserActivity).toHaveBeenCalled()
  })
})

test('图片预览里的单键不再传给页面快捷键；关掉后恢复', () => {
  const pageShortcut = vi.fn()
  document.addEventListener('keydown', pageShortcut)
  const view = render(<ImageLightbox src="data:image/png;base64,AA==" onClose={() => {}} />)
  fireEvent.keyDown(document.body, { key: 'r' })
  expect(pageShortcut).not.toHaveBeenCalled()
  expect(document.querySelector('img')?.style.transform).toContain('90deg')
  view.unmount()
  fireEvent.keyDown(document.body, { key: 'r' })
  expect(pageShortcut).toHaveBeenCalledTimes(1)
  document.removeEventListener('keydown', pageShortcut)
})

test('图片预览开着时在输入框（如 ⌘K 面板）里打字：按键归输入框，图片不动', () => {
  const pageShortcut = vi.fn()
  const onClose = vi.fn()
  document.addEventListener('keydown', pageShortcut)
  render(
    <>
      <input aria-label="搜索" />
      <ImageLightbox src="data:image/png;base64,AA==" onClose={onClose} />
    </>
  )
  const input = screen.getByLabelText('搜索')
  fireEvent.keyDown(input, { key: 'r' })
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  expect(pageShortcut).toHaveBeenCalledTimes(2)
  expect(document.querySelector('img')?.style.transform).not.toContain('90deg')
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledTimes(1)
  document.removeEventListener('keydown', pageShortcut)
})
