// @vitest-environment happy-dom

import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'
import {
  ALLUVIUM_FADE_DURATION_MS,
  ALLUVIUM_VELOCITY_BURST_CHARS,
  ALLUVIUM_WINDOW_COALESCE_MS,
  AlluviumRevealLedger,
  splitStreamingMarkdownBlocks
} from '@shared/assistant/components/alluviumStream'
import { TranslatedBody } from '@shared/components/email/TranslatedBody'

await i18n.changeLanguage('zh-CN')

beforeAll(() => {
  for (const key of ['ResizeObserver', 'IntersectionObserver'] as const) {
    if (!(key in globalThis)) {
      ;(globalThis as Record<string, unknown>)[key] = class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
        takeRecords(): [] {
          return []
        }
      }
    }
  }
})

let reducedMotionMatches = false
const originalMatchMedia = window.matchMedia
const originalAnimate = HTMLElement.prototype.animate

function installMatchMediaStub(): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reducedMotionMatches : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false
    })
  })
}

beforeEach(() => {
  reducedMotionMatches = false
  installMatchMediaStub()
})

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: originalMatchMedia
  })
  HTMLElement.prototype.animate = originalAnimate
  vi.restoreAllMocks()
})

describe('splitStreamingMarkdownBlocks', () => {
  test('splits paragraphs at blank-line boundaries and keeps trailing active block', () => {
    expect(splitStreamingMarkdownBlocks('')).toEqual({ settledBlocks: [], activeBlock: '' })
    expect(splitStreamingMarkdownBlocks('Single paragraph')).toEqual({
      settledBlocks: [],
      activeBlock: 'Single paragraph'
    })
    // A single trailing newline is not a blank-line boundary yet.
    expect(splitStreamingMarkdownBlocks('First line\n')).toEqual({
      settledBlocks: [],
      activeBlock: 'First line\n'
    })
    expect(splitStreamingMarkdownBlocks('First para\n\nSecond para\n\n\nThird para')).toEqual({
      settledBlocks: ['First para', 'Second para'],
      activeBlock: 'Third para'
    })
    expect(splitStreamingMarkdownBlocks('Finished para\n\n')).toEqual({
      settledBlocks: ['Finished para'],
      activeBlock: ''
    })
  })

  test('keeps unclosed code fences in activeBlock across blank lines and settles once closed', () => {
    const unclosedBackticks = 'Intro\n\n```ts\nconst a = 1\n\nconst b = 2'
    expect(splitStreamingMarkdownBlocks(unclosedBackticks)).toEqual({
      settledBlocks: ['Intro'],
      activeBlock: '```ts\nconst a = 1\n\nconst b = 2'
    })

    const unclosedTildes = '~~~python\ndef f():\n\n    return 1'
    expect(splitStreamingMarkdownBlocks(unclosedTildes)).toEqual({
      settledBlocks: [],
      activeBlock: unclosedTildes
    })

    // 4-backtick outer fence is not closed by an inner 3-backtick fence.
    const nestedFence = '````md\n```ts\nconst x = 1\n```\n\nstill inside'
    expect(splitStreamingMarkdownBlocks(nestedFence)).toEqual({
      settledBlocks: [],
      activeBlock: nestedFence
    })

    const closedFence = 'Intro\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\nSummary'
    expect(splitStreamingMarkdownBlocks(closedFence)).toEqual({
      settledBlocks: ['Intro', '```ts\nconst a = 1\n\nconst b = 2\n```'],
      activeBlock: 'Summary'
    })
  })

  test('keeps GFM tables intact while streaming and settles once followed by prose', () => {
    const streamingTable = 'Overview\n\n| Name | Value |\n| --- | --- |\n| Alpha | 1 |\n| Beta | 2'
    expect(splitStreamingMarkdownBlocks(streamingTable)).toEqual({
      settledBlocks: ['Overview'],
      activeBlock: '| Name | Value |\n| --- | --- |\n| Alpha | 1 |\n| Beta | 2'
    })

    const tableWithBlankGap = '| Name | Value |\n| --- | --- |\n\n| Alpha | 1 |'
    expect(splitStreamingMarkdownBlocks(tableWithBlankGap)).toEqual({
      settledBlocks: [],
      activeBlock: tableWithBlankGap
    })

    const settledTable = '| Name | Value |\n| --- | --- |\n| Alpha | 1 |\n\nNext paragraph'
    expect(splitStreamingMarkdownBlocks(settledTable)).toEqual({
      settledBlocks: ['| Name | Value |\n| --- | --- |\n| Alpha | 1 |'],
      activeBlock: 'Next paragraph'
    })
  })

  test('keeps $$ display math blocks intact across internal blank lines', () => {
    const unclosedMath = 'Formula:\n\n$$\nx = a + b\n\ny = c + d'
    expect(splitStreamingMarkdownBlocks(unclosedMath)).toEqual({
      settledBlocks: ['Formula:'],
      activeBlock: '$$\nx = a + b\n\ny = c + d'
    })

    const closedMath = '$$\nx = a + b\n\ny = c + d\n$$\n\nExplanation'
    expect(splitStreamingMarkdownBlocks(closedMath)).toEqual({
      settledBlocks: ['$$\nx = a + b\n\ny = c + d\n$$'],
      activeBlock: 'Explanation'
    })

    // Single-line display math opens and closes on the same line.
    const singleLineMath = '$$E = mc^2$$\n\nNext'
    expect(splitStreamingMarkdownBlocks(singleLineMath)).toEqual({
      settledBlocks: ['$$E = mc^2$$'],
      activeBlock: 'Next'
    })
  })
})

describe('AlluviumRevealLedger', () => {
  test('coalesces increments within 90ms and opens a new window afterward', () => {
    const ledger = new AlluviumRevealLedger()

    const s1 = ledger.planSegments('0:p-0', 'Hello', 1000)
    expect(s1).toEqual([
      {
        kind: 'fade',
        id: 1,
        text: 'Hello',
        startedAt: 1000,
        durationMs: ALLUVIUM_FADE_DURATION_MS
      }
    ])

    // 50ms later (< 90ms): coalesces into the same fade window id & startedAt.
    const s2 = ledger.planSegments('0:p-0', 'Hello world', 1050)
    expect(s2).toEqual([
      {
        kind: 'fade',
        id: 1,
        text: 'Hello world',
        startedAt: 1000,
        durationMs: ALLUVIUM_FADE_DURATION_MS
      }
    ])

    // At 1000 + 90ms: opens a second fade window while preserving window 1.
    const s3 = ledger.planSegments('0:p-0', 'Hello world!', 1000 + ALLUVIUM_WINDOW_COALESCE_MS)
    expect(s3).toEqual([
      {
        kind: 'fade',
        id: 1,
        text: 'Hello world',
        startedAt: 1000,
        durationMs: ALLUVIUM_FADE_DURATION_MS
      },
      {
        kind: 'fade',
        id: 2,
        text: '!',
        startedAt: 1000 + ALLUVIUM_WINDOW_COALESCE_MS,
        durationMs: ALLUVIUM_FADE_DURATION_MS
      }
    ])
  })

  test('merges expired fade spans back into plain text after 380ms', () => {
    const ledger = new AlluviumRevealLedger()

    ledger.planSegments('0:p-0', 'First ', 1000)
    ledger.planSegments('0:p-0', 'First second', 1120)

    // At t = 1380: window 1 (startedAt=1000) has reached 380ms -> plain; window 2 still fading.
    const mid = ledger.planSegments('0:p-0', 'First second', 1380)
    expect(mid).toEqual([
      { kind: 'plain', text: 'First ' },
      {
        kind: 'fade',
        id: 2,
        text: 'second',
        startedAt: 1120,
        durationMs: ALLUVIUM_FADE_DURATION_MS
      }
    ])

    // At t = 1500: window 2 (startedAt=1120) also expires -> single plain segment.
    const done = ledger.planSegments('0:p-0', 'First second', 1500)
    expect(done).toEqual([{ kind: 'plain', text: 'First second' }])
  })

  test('clamps cleanly without re-fading when text shrinks on **bold** closure', () => {
    const ledger = new AlluviumRevealLedger()

    // Reveal prefix, let it settle, then stream raw "**" that subsequently disappears when bold closes.
    ledger.planSegments('0:p-0', 'Hello ', 1000)
    ledger.planSegments('0:p-0', 'Hello **', 1400)

    // Raw text child shrinks from "Hello **" (8) back to "Hello " (6) once **bold** parses as <strong>.
    const afterShrink = ledger.planSegments('0:p-0', 'Hello ', 1420)
    expect(afterShrink).toEqual([{ kind: 'plain', text: 'Hello ' }])

    // Even shrinking into the already-settled prefix must never restart from opacity 0.
    const deeperShrink = ledger.planSegments('0:p-0', 'Hel', 1430)
    expect(deeperShrink).toEqual([{ kind: 'plain', text: 'Hel' }])

    // Subsequent growth after shrinkage only fades the newly appended tail.
    const regrowth = ledger.planSegments('0:p-0', 'Hello again', 1450)
    expect(regrowth).toEqual([
      { kind: 'plain', text: 'Hel' },
      {
        kind: 'fade',
        id: 3,
        text: 'lo again',
        startedAt: 1450,
        durationMs: ALLUVIUM_FADE_DURATION_MS
      }
    ])
  })

  test('applies velocity burst solid bypass for large deltas within 60ms and clears on reset()', () => {
    const ledger = new AlluviumRevealLedger()

    ledger.planSegments('0:p-0', 'Intro ', 1000)
    const burst = 'Intro ' + 'x'.repeat(ALLUVIUM_VELOCITY_BURST_CHARS)
    const afterBurst = ledger.planSegments('0:p-0', burst, 1030)
    expect(afterBurst).toEqual([{ kind: 'plain', text: burst }])

    ledger.reset()
    const fresh = ledger.planSegments('0:p-0', 'Fresh', 2000)
    expect(fresh).toEqual([
      {
        kind: 'fade',
        id: 1,
        text: 'Fresh',
        startedAt: 2000,
        durationMs: ALLUVIUM_FADE_DURATION_MS
      }
    ])
  })
})

describe('TranslatedBody + Streamdown v2.5 Alluvium integration', () => {
  test('renders wrapped phrase spans with opacity-only WAAPI fade across incremental updates and zero React errors', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const cancelSpy = vi.fn()
    const animateSpy = vi.fn().mockImplementation(
      () =>
        ({
          cancel: cancelSpy
        }) as unknown as Animation
    )
    HTMLElement.prototype.animate = animateSpy

    const onOpenLink = vi.fn()
    const { container, rerender } = render(
      <TranslatedBody streaming text="Hello " onOpenLinkInBrowser={onOpenLink} />
    )

    // Verify Streamdown v2.5 invokes custom `p` component in mode="streaming" and wraps phrase spans.
    await waitFor(() => {
      const spans = container.querySelectorAll('[data-alluvium-phrase="fade"]')
      expect(spans.length).toBeGreaterThan(0)
      expect(container.textContent).toContain('Hello')
    })

    // Verify WAAPI calls use pure compositor opacity only (ZERO filter/blur) and target easing.
    expect(animateSpy).toHaveBeenCalled()
    for (const call of animateSpy.mock.calls) {
      const [keyframes, options] = call as [Array<Record<string, unknown>>, KeyframeAnimationOptions]
      expect(Array.isArray(keyframes)).toBe(true)
      for (const frame of keyframes) {
        expect(frame).toHaveProperty('opacity')
        expect(frame).not.toHaveProperty('filter')
      }
      expect(options.easing).toBe('cubic-bezier(0.165, 0.84, 0.44, 1)')
      expect(options.fill).toBe('forwards')
    }

    const helloSpanBefore = container.querySelector('[data-alluvium-phrase="fade"]')
    expect(helloSpanBefore?.textContent).toBe('Hello')
    const animateCallsAfterFirstRender = animateSpy.mock.calls.length

    // Incremental update within the same block (inline bold + link).
    rerender(
      <TranslatedBody
        streaming
        text="Hello **world** and [docs](https://example.com)"
        onOpenLinkInBrowser={onOpenLink}
      />
    )
    await waitFor(() => {
      expect(container.textContent).toContain('world')
      expect(container.querySelector('a[href^="https://example.com"]')).toBeTruthy()
      expect(container.querySelector('button[aria-label]')).toBeTruthy()
    })
    // The original "Hello " phrase span DOM node stays mounted in place without restarting its fade.
    expect(container.querySelector('[data-alluvium-phrase="fade"]')).toBe(helloSpanBefore)
    expect(animateSpy.mock.calls.length).toBeGreaterThan(animateCallsAfterFirstRender)

    // Second paragraph / list triggers block settlement of paragraph 1 into .alluvium-settled-block.
    rerender(
      <TranslatedBody
        streaming
        text={'Hello **world** and [docs](https://example.com)\n\n- First item\n- Second item'}
        onOpenLinkInBrowser={onOpenLink}
      />
    )
    await waitFor(() => {
      expect(container.querySelectorAll('.alluvium-settled-block')).toHaveLength(1)
      const listItems = container.querySelectorAll('li')
      expect(listItems).toHaveLength(2)
      expect(container.querySelectorAll('li [data-alluvium-phrase="fade"]').length).toBeGreaterThan(
        0
      )
    })

    // Switching streaming -> false renders static Streamdown cleanly with no phrase wrappers.
    rerender(
      <TranslatedBody
        streaming={false}
        text={'Hello **world** and [docs](https://example.com)\n\n- First item\n- Second item'}
        onOpenLinkInBrowser={onOpenLink}
      />
    )
    await waitFor(() => {
      expect(container.querySelectorAll('.alluvium-settled-block')).toHaveLength(0)
      expect(container.querySelectorAll('[data-alluvium-phrase]')).toHaveLength(0)
      expect(container.textContent).toContain('Second item')
    })

    expect(consoleErrorSpy).not.toHaveBeenCalled()
  })

  test('prefers-reduced-motion renders plain spans without calling el.animate', async () => {
    reducedMotionMatches = true
    installMatchMediaStub()

    const animateSpy = vi.fn()
    HTMLElement.prototype.animate = animateSpy

    const { container } = render(<TranslatedBody streaming text="Reduced motion prose" />)

    await waitFor(() => {
      const spans = container.querySelectorAll('[data-alluvium-phrase="reduced"]')
      expect(spans.length).toBeGreaterThan(0)
      expect(container.textContent).toContain('Reduced motion prose')
    })

    expect(animateSpy).not.toHaveBeenCalled()
  })
})
