import type { Bot } from './agent'
import { calm, clamp, draggable, springBack } from './motion'

/** 与产品一致：点了发送先排队，这么多秒内可以撤销 */
const UNDO_SECONDS = 10
const THROW = 120
/** 不能往那边拖的时候，只跟着手走这么一点 */
const STIFF = 0.16
const NOTICE_MS = 6000

export interface Letter {
  /** 从窗口后面举起来，等着发 */
  hold(): void
  /** 飞走 */
  release(): Promise<void>
  /** 收回去 */
  cancel(): void
}

type Out = 'right' | 'left' | 'up'

export function initDeck(root: HTMLElement, bot: Bot, letter: Letter) {
  const $ = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-${name}]`)!
  const strings: Record<string, string> = JSON.parse(root.dataset.strings!)
  const cards = [...root.querySelectorAll<HTMLElement>('[data-card]')]
  const label = (card: HTMLElement, n: number) =>
    card.querySelector<HTMLElement>(`[data-choose="${n}"]`)!.dataset.label!
  /** 向右拖等于按推荐项。发出去的事不能一拖就发，答题卡没有推荐项，这两种只能往左 */
  const goesRight = (card: HTMLElement) => card.dataset.kind === 'start'
  let queue = [...cards]
  let lastAnswered: HTMLElement | null = null

  function render() {
    cards.forEach((card) => {
      const at = queue.indexOf(card)
      card.inert = at !== 0
      if (at >= 0) {
        card.style.setProperty('--p', String(at))
        card.removeAttribute('data-out')
      }
    })
    $('empty').inert = queue.length > 0
    const ready = queue.filter((c) => c.dataset.kind === 'send').length
    const asks = queue.length - ready
    const head = ready && asks ? 'headBoth' : ready ? 'headReady' : asks ? 'headAsks' : 'headNone'
    $('badge').textContent = queue.length ? String(queue.length) : ''
    $('more').textContent = queue.length > 1 ? strings.more.replace('{n}', String(queue.length - 1)) : ''
    $('heading').textContent = strings[head]
      .replace('{ready}', String(ready))
      .replace('{asks}', String(asks))
  }

  // ── 牌堆下面那一行：平时是拖动提示，作答后换成「已选……撤销」 ──
  let noticeTimer = 0
  function showHint() {
    clearTimeout(noticeTimer)
    lastAnswered = null
    $('undo').hidden = true
    $('hint').textContent = queue[0] ? strings[goesRight(queue[0]) ? 'hint' : 'hintLeft'] : ''
  }
  function showAnswered(card: HTMLElement, text: string) {
    clearTimeout(noticeTimer)
    lastAnswered = card
    $('hint').textContent = text
    $('undo').hidden = false
    noticeTimer = window.setTimeout(showHint, NOTICE_MS)
  }

  // ── 发送：排队、倒计时、飞走 ──
  let countdown = 0
  let outboundTimer = 0
  let sending: HTMLElement | null = null
  function outbound(text: string | null, canUndo = false) {
    clearTimeout(outboundTimer)
    $('outbound').hidden = text === null
    $('outbound-text').textContent = text
    $('outbound-undo').hidden = !canUndo
  }
  function stopCountdown() {
    clearInterval(countdown)
    $('outbound-bar').getAnimations().forEach((a) => a.cancel())
    sending = null
  }
  function queueSend(card: HTMLElement) {
    let left = UNDO_SECONDS
    sending = card
    const tell = () =>
      outbound(`${strings.queued} · ${strings.seconds.replace('{n}', String(left))}`, true)
    tell()
    if (!calm) {
      $('outbound-bar').animate([{ scale: '1 1' }, { scale: '0 1' }], UNDO_SECONDS * 1000)
    }
    letter.hold()
    countdown = window.setInterval(async () => {
      left -= 1
      if (left > 0) return tell()
      stopCountdown()
      outbound(strings.sent)
      await letter.release()
      bot.smile()
      bot.look(queue[0] ?? null)
      outboundTimer = window.setTimeout(() => outbound(null), NOTICE_MS)
    }, 1000)
  }

  function leave(out: Out) {
    const card = queue.shift()!
    card.dataset.out = out
    render()
    bot.look(queue[0] ?? null)
    showHint()
    // 焦点原来在这张卡上，跟到下一张，键盘可以接着按
    if (card.contains(document.activeElement)) {
      const next = queue[0] ?? $('empty')
      next.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
    }
    return card
  }
  function putBack(card: HTMLElement) {
    queue.unshift(card)
    render()
    showHint()
    bot.look(card)
  }
  function choose(n: number, out: Out = 'right') {
    const card = queue[0]
    if (card.dataset.kind === 'send' && n === 0) {
      leave('up')
      return queueSend(card)
    }
    leave(out)
    bot.wink()
    showAnswered(card, strings.chose.replace('{label}', label(card, n)))
  }
  function setAside() {
    const card = leave('left')
    bot.wink()
    showAnswered(card, strings.setAside)
  }

  root.addEventListener('click', (e) => {
    const button = (e.target as Element).closest('button')
    if (!button) return
    if (button.dataset.choose) choose(Number(button.dataset.choose))
    else if ('open' in button.dataset) document.querySelector('#matter')!.scrollIntoView()
    else if ('aside' in button.dataset) setAside()
    else if ('edit' in button.dataset) {
      const draft = queue[0].querySelector<HTMLElement>('[data-draft]')!
      draft.contentEditable = 'plaintext-only'
      draft.focus()
      getSelection()?.selectAllChildren(draft)
      getSelection()?.collapseToEnd()
    } else if ('undo' in button.dataset && lastAnswered) putBack(lastAnswered)
    else if ('outboundUndo' in button.dataset && sending) {
      const card = sending
      stopCountdown()
      letter.cancel()
      putBack(card)
      outbound(strings.unsent)
      outboundTimer = window.setTimeout(() => outbound(null), NOTICE_MS)
    } else if ('again' in button.dataset) {
      queue = sending ? cards.filter((c) => c !== sending) : [...cards]
      render()
      showHint()
      bot.look(queue[0])
    }
  })
  root.addEventListener('input', (e) => {
    const card = (e.target as Element).closest('[data-card]')
    card?.querySelector<HTMLElement>('[data-edited]')?.removeAttribute('hidden')
  })
  // 和产品一样能用键盘答：指针停在窗口上，或者焦点在里面的时候
  addEventListener('keydown', (e) => {
    const focus = document.activeElement as HTMLElement
    if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || !queue[0]) return
    if (focus.matches('input, [contenteditable="plaintext-only"]')) {
      if (e.key === 'Escape') focus.blur()
      const note = 'note' in focus.dataset ? (focus as HTMLInputElement).value.trim() : ''
      if (e.key !== 'Enter' || !note) return
      // 焦点马上会到下一张的按钮上，别让这一下回车又按到它
      e.preventDefault()
      const card = leave('right')
      bot.smile()
      return showAnswered(card, strings.noted.replace('{note}', note))
    }
    if (!root.matches(':hover') && !root.contains(focus)) return
    if (e.key === 'Enter' && focus !== document.body) return
    const button = queue[0].querySelector<HTMLElement>(`[data-key="${CSS.escape(e.key.toLowerCase())}"]`)
    if (!button) return
    e.preventDefault()
    button.click()
  })
  root.addEventListener('focusout', (e) => {
    const draft = e.target as HTMLElement
    if ('draft' in draft.dataset) draft.contentEditable = 'false'
  })

  for (const card of cards) {
    draggable(card, {
      start: (e) => !(e.target as Element).closest('input, [contenteditable="plaintext-only"]'),
      move(x) {
        const dx = x > 0 && !goesRight(card) ? x * STIFF : x
        card.style.transform = `translateX(${dx}px) rotate(${clamp(dx / 60, -4, 4)}deg)`
        card.style.setProperty('--pull', String(clamp(dx / THROW, -1, 1)))
        card.style.setProperty('--tint', dx < 0 ? 'var(--ui-fg-2)' : 'var(--ui-accent)')
      },
      end(x) {
        const dx = x > 0 && !goesRight(card) ? x * STIFF : x
        card.style.transform = ''
        card.style.removeProperty('--pull')
        if (dx > THROW && goesRight(card)) choose(0)
        else if (dx < -THROW) setAside()
        else springBack(card, dx, 0, clamp(dx / 60, -4, 4))
      },
    })
  }

  return { front: () => queue[0] ?? null }
}
