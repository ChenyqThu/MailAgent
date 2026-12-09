// @vitest-environment happy-dom
//
// fe-review P2-9 — ErrorBoundary contract: prop-less default screen
// (backward compat with the App.tsx root usage), render-prop fallback with a
// working `reset` handle (children come back as a fresh mount), resetKeys
// auto-reset on content-identity change, and console label attribution.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'
import { CrashFallback, ErrorBoundary } from '../../src/shared/components/ErrorBoundary'

await i18n.changeLanguage('zh-CN')

let armed = true
let mounts = 0

function Bomb(): React.ReactElement {
  mounts += 1
  if (armed) throw new Error('boom')
  return <div data-testid="alive">alive</div>
}

beforeEach(() => {
  armed = true
  mounts = 0
  // React and the boundary both log the caught error — silence the noise and
  // let the label test read the recorded call args.
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ErrorBoundary', () => {
  test('prop-less usage renders the localized recovery page; stack stays in folded details', () => {
    const { getByText, queryByText, container } = render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>
    )
    expect(getByText(i18n.t('errorBoundary.title'))).toBeTruthy()
    expect(getByText(i18n.t('errorBoundary.reload'))).toBeTruthy()
    expect(getByText(i18n.t('errorBoundary.copy'))).toBeTruthy()
    expect(queryByText('Render error')).toBeNull()
    const details = container.querySelector('details')
    expect(details).toBeTruthy()
    expect(details?.open).toBe(false)
    expect(details?.textContent).toContain('boom')
  })

  // 不传 fallback 的边界（App 根、轻窗）一崩就是整个窗口被换掉，不能说「其他部分不受影响」。
  test('prop-less (whole-window) page does not claim the rest of the app still works', () => {
    const { getByText, queryByText } = render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>
    )
    expect(getByText(i18n.t('errorBoundary.appHint'))).toBeTruthy()
    expect(queryByText(i18n.t('errorBoundary.hint'))).toBeNull()
  })

  test('route-scoped CrashFallback says the rest of the app is unaffected', () => {
    const { getByText } = render(
      <CrashFallback scope="route" error={new Error('boom')} onRetry={() => {}} />
    )
    expect(getByText(i18n.t('errorBoundary.hint'))).toBeTruthy()
  })

  test('default recovery page: 重试 remounts the crashed subtree', () => {
    const { getByText, getByTestId } = render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>
    )
    armed = false
    fireEvent.click(getByText(i18n.t('common.retry')))
    expect(getByTestId('alive')).toBeTruthy()
  })

  test('default recovery page: 复制错误详情 writes message + stack and confirms on the button', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const { getByText } = render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>
    )
    fireEvent.click(getByText(i18n.t('errorBoundary.copy')))
    await waitFor(() => expect(getByText(i18n.t('common.copied'))).toBeTruthy())
    const [copied] = writeText.mock.calls[0] as unknown as [string]
    expect(copied).toContain('boom')
    expect(copied).toContain('Component stack:')
    vi.unstubAllGlobals()
  })

  test('fallback render-prop receives the error and a reset that remounts children', () => {
    const { getByText, getByTestId, queryByTestId } = render(
      <ErrorBoundary
        fallback={({ error, reset }) => (
          <button type="button" onClick={reset}>
            retry:{error.message}
          </button>
        )}
      >
        <Bomb />
      </ErrorBoundary>
    )
    expect(queryByTestId('alive')).toBeNull()
    const mountsAtCrash = mounts
    armed = false
    fireEvent.click(getByText('retry:boom'))
    // Children are back, and as a NEW mount — React unmounted the crashed
    // subtree on catch, so clearing the error is the remount the chat panel
    // relies on (no extra key machinery).
    expect(getByTestId('alive')).toBeTruthy()
    expect(mounts).toBeGreaterThan(mountsAtCrash)
  })

  test('resetKeys change while crashed auto-clears the error; same keys keep it held', () => {
    const ui = (key: string): React.ReactElement => (
      <ErrorBoundary resetKeys={[key]} fallback={() => <div data-testid="fallback" />}>
        <Bomb />
      </ErrorBoundary>
    )
    const { rerender, getByTestId, queryByTestId } = render(ui('session-a'))
    expect(getByTestId('fallback')).toBeTruthy()
    armed = false
    rerender(ui('session-a'))
    expect(queryByTestId('alive')).toBeNull()
    rerender(ui('session-b'))
    expect(getByTestId('alive')).toBeTruthy()
  })

  test('label prefixes the console attribution', () => {
    render(
      <ErrorBoundary label="chat-panel" fallback={() => <div />}>
        <Bomb />
      </ErrorBoundary>
    )
    const calls = vi.mocked(console.error).mock.calls
    expect(calls.some((args) => args[0] === '[ErrorBoundary:chat-panel]')).toBe(true)
  })
})
