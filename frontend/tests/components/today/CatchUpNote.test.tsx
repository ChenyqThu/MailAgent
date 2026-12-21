// @vitest-environment happy-dom
//
// 补课入口（阶段 5 契约 3.8、安全线 S3）：出现、消失、「知道了」调接口、「逐张看」只移焦点、
// 只显示件数和本地文案。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { AmbientData } from '@shared/api/assistant'
import i18n from '@shared/i18n'

const { getAmbient, markCatchUpSeen, toastFailure, motionState } = vi.hoisted(() => ({
  getAmbient: vi.fn(),
  markCatchUpSeen: vi.fn(),
  toastFailure: vi.fn(),
  motionState: { reduce: false }
}))
vi.mock('@shared/api/assistant', () => ({ getAmbient, markCatchUpSeen }))
vi.mock('@shared/lib/toastFailure', () => ({ toastFailure }))
vi.mock('@shared/hooks/useReducedMotion', () => ({ useReducedMotion: () => motionState.reduce }))

const { CatchUpNote } = await import('@shared/components/today/assistant/CatchUpNote')

await i18n.changeLanguage('zh-CN')

function ambient(catch_up: AmbientData['catch_up']): AmbientData {
  return { needs_me: 2, working: 0, presence: 'at_desk', catch_up, generated_at_ms: 1 }
}
const AWAY = { from_ms: 1, to_ms: 2, new_count: 3 }

function mount(onReview = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <CatchUpNote onReview={onReview} />
    </QueryClientProvider>
  )
  return { client, onReview }
}

beforeEach(() => {
  vi.clearAllMocks()
  motionState.reduce = false
  markCatchUpSeen.mockResolvedValue({ ok: true })
})
afterEach(cleanup)

describe('补课行', () => {
  test('有补课时显示件数和两个按钮', async () => {
    getAmbient.mockResolvedValue(ambient(AWAY))
    mount()
    expect((await screen.findByTestId('catch-up-note')).textContent).toContain(
      '离开期间的 3 件新事'
    )
    expect(screen.getByRole('button', { name: '逐张看' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '知道了' })).toBeTruthy()
  })

  test('没有补课、读不到时整行不出现', async () => {
    getAmbient.mockResolvedValue(ambient(null))
    mount()
    await waitFor(() => expect(getAmbient).toHaveBeenCalled())
    expect(screen.queryByTestId('catch-up-note')).toBeNull()
    cleanup()
    getAmbient.mockRejectedValue(new Error('boom'))
    mount()
    await waitFor(() => expect(getAmbient).toHaveBeenCalledTimes(2))
    expect(screen.queryByTestId('catch-up-note')).toBeNull()
  })

  test('减少动效时也照常显示', async () => {
    motionState.reduce = true
    getAmbient.mockResolvedValue(ambient(AWAY))
    mount()
    expect(await screen.findByTestId('catch-up-note')).toBeTruthy()
  })

  test('「知道了」调接口，成功后整行消失', async () => {
    getAmbient.mockResolvedValueOnce(ambient(AWAY)).mockResolvedValue(ambient(null))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: '知道了' }))
    await waitFor(() => expect(markCatchUpSeen).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByTestId('catch-up-note')).toBeNull())
  })

  test('「知道了」失败：整行还在，弹出本地化的失败提示', async () => {
    getAmbient.mockResolvedValue(ambient(AWAY))
    markCatchUpSeen.mockRejectedValue(new Error('server said no'))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: '知道了' }))
    await waitFor(() => expect(toastFailure).toHaveBeenCalledTimes(1))
    expect(toastFailure.mock.calls[0]![0].title).toBe('没能标记为已看')
    expect(screen.getByTestId('catch-up-note')).toBeTruthy()
  })

  test('「逐张看」只通知调用方，不标记已看，整行仍在', async () => {
    getAmbient.mockResolvedValue(ambient(AWAY))
    const { onReview } = mount()
    fireEvent.click(await screen.findByRole('button', { name: '逐张看' }))
    expect(onReview).toHaveBeenCalledTimes(1)
    // 变更是异步发出的，等一拍再断言，否则「顺手标记已看」的写法也能通过。
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(markCatchUpSeen).not.toHaveBeenCalled()
    expect(screen.getByTestId('catch-up-note')).toBeTruthy()
  })

  test('数据到达时不抢焦点', async () => {
    getAmbient.mockResolvedValue(ambient(AWAY))
    mount()
    await screen.findByTestId('catch-up-note')
    expect(document.activeElement).toBe(document.body)
  })

  test('只显示件数和本地文案：接口里多出的文字字段不进界面', async () => {
    getAmbient.mockResolvedValue(
      ambient({ ...AWAY, title: '<img src=x onerror=alert(1)>[链接](http://example.test)' })
    )
    mount()
    const note = await screen.findByTestId('catch-up-note')
    expect(note.textContent).toBe('离开期间的 3 件新事逐张看知道了')
    expect(note.querySelector('img, a')).toBeNull()
  })
})
