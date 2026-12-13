// @vitest-environment happy-dom
//
// F1 边缘状态原语：失败态给「复制详情」、旧数据提示、状态徽标、后台不可达横幅。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import { BackendStatusBanner } from '@shared/components/feedback/BackendStatusBanner'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { StatusChip } from '@shared/components/feedback/StatusChip'
import { API_READY_CHANNEL } from '@shared/lib/ipcChannels'

await i18n.changeLanguage('zh-CN')

function networkError(): Error {
  return Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8200'), { code: 'E_NETWORK' })
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('QueryErrorState', () => {
  test('传了 error：正文是人话，原始报错只进「复制详情」', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const onRetry = vi.fn()
    render(<QueryErrorState title="列表没加载出来" onRetry={onRetry} error={networkError()} />)

    expect(screen.getByText(i18n.t('errors.network'))).toBeTruthy()
    expect(screen.queryByText(/ECONNREFUSED/)).toBeNull()

    // 这里是重新读数据，默认按钮叫「重新加载」，不叫「重试」。
    expect(screen.queryByText(i18n.t('common.retry'))).toBeNull()
    fireEvent.click(screen.getByText(i18n.t('common.reload')))
    expect(onRetry).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByText(i18n.t('common.copyDetails')))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const copied = writeText.mock.calls[0] as unknown as [string]
    expect(copied[0]).toContain('E_NETWORK')
    expect(copied[0]).toContain('ECONNREFUSED')
    // 结果写在按钮上：根边界兜底时没有 toast 可弹。
    await waitFor(() => expect(screen.getByText(i18n.t('common.copied'))).toBeTruthy())
  })

  test('没传 error：不出「复制详情」，既有调用方式不变', () => {
    render(<QueryErrorState title="t" hint="h" retryLabel="再拉" onRetry={() => {}} />)
    expect(screen.getByText('再拉')).toBeTruthy()
    expect(screen.queryByText(i18n.t('common.copyDetails'))).toBeNull()
  })
})

describe('StaleDataNotice', () => {
  test('说明显示的是哪个时刻的数据，并能重新加载', () => {
    const onRetry = vi.fn()
    const at = new Date(2026, 11, 9, 9, 5).getTime()
    render(<StaleDataNotice updatedAt={at} onRetry={onRetry} />)
    const time = new Date(at).toLocaleString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
    expect(screen.getByText(i18n.t('errors.staleData', { time }))).toBeTruthy()
    fireEvent.click(screen.getByText(i18n.t('common.reload')))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})

describe('StatusChip', () => {
  test('文字和图标都在，不只靠颜色', () => {
    const { container } = render(<StatusChip tone="fail" label="不可达" />)
    expect(screen.getByText('不可达')).toBeTruthy()
    expect(container.querySelector('[data-tone="fail"] svg')).toBeTruthy()
  })
})

describe('BackendStatusBanner', () => {
  function Failing({ fn }: { fn: () => Promise<string> }): React.ReactElement {
    const q = useQuery({ queryKey: ['probe-target'], queryFn: fn, retry: false })
    return <div data-testid="target">{q.data ?? q.status}</div>
  }

  // 主进程的 serve-api 就绪广播：装一个假的 ipcRenderer，把监听器接出来手动触发。
  let emitApiReady: () => void = () => {}
  beforeEach(() => {
    const on = vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      if (channel === API_READY_CHANNEL) emitApiReady = () => listener({})
      return () => {}
    })
    Object.assign(window, { electron: { ipcRenderer: { on } } })
  })
  afterEach(() => {
    delete (window as { electron?: unknown }).electron
    emitApiReady = () => {}
  })

  test('就绪之后查询连不上且健康探测也失败 → 出横幅；恢复后收起并重拉失败的查询', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL): Promise<Response> => {
      throw new TypeError('Failed to fetch')
    })
    vi.stubGlobal('fetch', fetchMock)
    let fail = true
    const fn = vi.fn(async () => {
      if (fail) throw networkError()
      return 'loaded'
    })
    const qc = new QueryClient()
    render(
      <QueryClientProvider client={qc}>
        <Failing fn={fn} />
        <BackendStatusBanner />
      </QueryClientProvider>
    )
    await waitFor(() => expect(screen.getByTestId('target').textContent).toBe('error'))
    act(() => emitApiReady())

    await waitFor(() => expect(screen.getByTestId('backend-status-banner')).toBeTruthy())
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/api\/health$/)

    fail = false
    fetchMock.mockImplementation(async () => ({ ok: true }) as Response)
    fireEvent.click(screen.getByText(i18n.t('common.retry')))

    await waitFor(() => expect(screen.queryByTestId('backend-status-banner')).toBeNull())
    await waitFor(() => expect(screen.getByTestId('target').textContent).toBe('loaded'))
  })

  test('关掉横幅后不再弹；恢复后又连不上时重新出现', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL): Promise<Response> => {
      throw new TypeError('Failed to fetch')
    })
    vi.stubGlobal('fetch', fetchMock)
    let fail = true
    const qc = new QueryClient()
    render(
      <QueryClientProvider client={qc}>
        <Failing
          fn={async () => {
            if (fail) throw networkError()
            return 'loaded'
          }}
        />
        <BackendStatusBanner />
      </QueryClientProvider>
    )
    await waitFor(() => expect(screen.getByTestId('target').textContent).toBe('error'))
    act(() => emitApiReady())
    await waitFor(() => expect(screen.getByTestId('backend-status-banner')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.close') }))
    expect(screen.queryByTestId('backend-status-banner')).toBeNull()

    // 还断着：再探一次也不重新弹。
    const probes = fetchMock.mock.calls.length
    await act(async () => emitApiReady())
    expect(fetchMock.mock.calls.length).toBeGreaterThan(probes)
    expect(screen.queryByTestId('backend-status-banner')).toBeNull()

    fail = false
    fetchMock.mockImplementation(async () => ({ ok: true }) as Response)
    act(() => emitApiReady())
    await waitFor(() => expect(screen.getByTestId('target').textContent).toBe('loaded'))

    fail = true
    fetchMock.mockImplementation(async () => {
      throw new TypeError('Failed to fetch')
    })
    await act(async () => emitApiReady())
    await waitFor(() => expect(screen.getByTestId('backend-status-banner')).toBeTruthy())
  })

  test('E_NETWORK 来自别的本机服务、后台本身健康 → 不出横幅', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => ({ ok: true }) as Response)
    vi.stubGlobal('fetch', fetchMock)
    const qc = new QueryClient()
    render(
      <QueryClientProvider client={qc}>
        <Failing
          fn={async () => {
            throw networkError()
          }}
        />
        <BackendStatusBanner />
      </QueryClientProvider>
    )
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByTestId('target').textContent).toBe('error'))
    expect(screen.queryByTestId('backend-status-banner')).toBeNull()
  })

  // 主进程开窗不等 serve-api：冷启动时查询先连不上是正常的，不能每次启动都先报一次「连不上」。
  test('冷启动还没收到就绪广播：查询连不上、探测也失败 → 不出横幅；就绪后查询自己恢复', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL): Promise<Response> => {
      throw new TypeError('Failed to fetch')
    })
    vi.stubGlobal('fetch', fetchMock)
    let fail = true
    const qc = new QueryClient()
    render(
      <QueryClientProvider client={qc}>
        <Failing
          fn={async () => {
            if (fail) throw networkError()
            return 'loaded'
          }}
        />
        <BackendStatusBanner />
      </QueryClientProvider>
    )
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(screen.queryByTestId('backend-status-banner')).toBeNull()

    fail = false
    fetchMock.mockImplementation(async () => ({ ok: true }) as Response)
    act(() => emitApiReady())
    await waitFor(() => expect(screen.getByTestId('target').textContent).toBe('loaded'))
    expect(screen.queryByTestId('backend-status-banner')).toBeNull()
  })

  test('一直等不到就绪（后台没起来）→ 过了开窗宽限期照样出横幅', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const fetchMock = vi.fn(async (_input: RequestInfo | URL): Promise<Response> => {
        throw new TypeError('Failed to fetch')
      })
      vi.stubGlobal('fetch', fetchMock)
      const qc = new QueryClient()
      render(
        <QueryClientProvider client={qc}>
          <Failing
            fn={async () => {
              throw networkError()
            }}
          />
          <BackendStatusBanner />
        </QueryClientProvider>
      )
      await waitFor(() => expect(fetchMock).toHaveBeenCalled())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
      expect(screen.queryByTestId('backend-status-banner')).toBeNull()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000)
      })
      expect(screen.getByTestId('backend-status-banner')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })
})
