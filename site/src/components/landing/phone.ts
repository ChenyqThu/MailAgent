/** 18:40：助手跳进手机，打开「今日」，然后这台手机就归访客操作了。 */
import { agent, cast } from './agent'
import { hop } from './follow'
import { calm, clamp, draggable, EASE_OUT, springBack, wait } from './motion'

const root = document.querySelector<HTMLElement>('[data-phone]')!
const $ = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-${name}]`)!
const all = (name: string) => [...root.querySelectorAll<HTMLElement>(`[data-${name}]`)]
const strings: Record<string, string> = JSON.parse(root.dataset.strings!)
const perch = $('perch')
const bot = cast('phone')

// ── 翻页：助手跟着换地方 ──
const pages = new Map(all('name').map((page) => [page.dataset.name!, page]))
const slots = new Map(all('slot').map((slot) => [slot.dataset.slot!, slot]))
const TABS = all('tab').map((tab) => tab.dataset.tab!)
/** 点进去之前、问助手之前在看的那一页 */
let tab = 'today'
let below = 'today'

/** 助手坐到这一格。格子在按钮里时，点它就是点那个按钮，不是换装 */
function seat(name: string) {
  const slot = slots.get(slots.has(name) ? name : 'dock')!
  slot.append(perch)
  agent.button.toggleAttribute('data-through', !!slot.closest('button'))
}

function go(name: string, from: Keyframe) {
  const focused = document.activeElement?.closest<HTMLElement>('[data-name], [data-dock]')
  hop(() => {
    root.dataset.page = name
    for (const [key, page] of pages) page.hidden = key !== name
    const isTab = TABS.includes(name)
    if (isTab) tab = name
    $('dock').hidden = !isTab
    for (const button of all('tab')) button.toggleAttribute('aria-current', button.dataset.tab === name)
    seat(name)
  })
  const page = pages.get(name)!
  // 焦点所在的那一页收起来了，把它带到新的一页
  if (focused?.hidden) page.focus({ preventScroll: true })
  if (!calm) page.animate([from, {}], { duration: 320, easing: EASE_OUT })
  bot.look(null)
}
const FADE: Keyframe = { opacity: 0 }
const PUSH: Keyframe = { transform: 'translateX(34%)', opacity: 0 }
const RISE: Keyframe = { transform: 'translateY(40%)', opacity: 0 }

// ── 今日：一叠等你决定的卡 ──
const stack = $('stack')
const cards = all('decision')
let queue = [...cards]
const THROW = 0.34

/** flying 是正在飞出去的那张，落地之前别动它 */
function deal(flying?: HTMLElement) {
  cards.forEach((card) => {
    if (card === flying) return
    const at = queue.indexOf(card)
    card.inert = at !== 0
    if (at < 0) return
    card.removeAttribute('data-out')
    card.removeAttribute('data-gone')
    card.style.setProperty('--at', String(at))
  })
  const line = [strings.briefClear, strings.briefOne][queue.length] ?? strings.brief
  $('brief').textContent = line.replace('{n}', String(queue.length))
  fit()
}
function fit() {
  if (!stack.offsetParent) return
  const front = queue[0]?.offsetHeight ?? 0
  const step = parseFloat(getComputedStyle(stack).fontSize) * (11 / 17)
  stack.style.setProperty('--front', `${front}px`)
  stack.style.setProperty('--height', `${front ? front + (queue.length - 1) * step : 0}px`)
}
/** 最上面那张飞走，后面的马上接上来 */
function leave(side: 'left' | 'right') {
  const card = queue.shift()!
  card.dataset.out = side
  deal()
  setTimeout(() => card.dataset.out && card.toggleAttribute('data-gone', true), 400)
  bot.look(queue[0] ?? null)
  return card
}

/** 给周岚的回信点过发送了，助手的回答要跟着变 */
let sent = false
let undoTimer = 0
let undone: (() => void) | null = null
let commit: (() => void) | null = null
function closePill() {
  clearTimeout(undoTimer)
  $('undo-pill').hidden = true
  commit?.()
  commit = undone = null
}
function offer(text: string, seconds: number, undo: () => void, done?: () => void) {
  closePill()
  undone = undo
  commit = done ?? null
  const pill = $('undo-pill')
  pill.firstElementChild!.textContent = text
  pill.hidden = false
  if (!calm) pill.animate([{ transform: 'translateY(60%) scale(.9)', opacity: 0 }, {}], { duration: 300, easing: EASE_OUT })
  undoTimer = window.setTimeout(closePill, seconds * 1000)
}

function pick(button: HTMLElement) {
  const n = Number(button.dataset.pick)
  const kind = queue[0].dataset.kind
  const byKeyboard = button.matches(':focus-visible')
  const card = leave(n === 0 || kind === 'answer' ? 'right' : 'left')
  bot.wink()
  const putBack = () => {
    sent = false
    queue.unshift(card)
    deal()
    bot.look(card)
  }
  const sending = kind === 'send' && n === 0
  sent ||= sending
  offer(button.dataset.undo!, sending ? 10 : 5, putBack, sending ? answered : undefined)
  if (byKeyboard) $('undo-tap').focus()
}
/** 回信真的发出去了：那封信就不用再处理了 */
function answered() {
  const mail = root.querySelector<HTMLElement>('[data-open="mail-0"]')!
  mail.dataset.flags = mail.dataset.flags!.replace('need', '').replace('unread', '')
  show(pages.get('mail')!)
  bot.smile()
}

for (const card of cards) {
  draggable(card, {
    start: () => queue.length > 1,
    move(dx) {
      card.style.transform = `translateX(${dx}px) rotate(${clamp(dx / 50, -7, 7)}deg)`
    },
    end(dx) {
      card.style.transform = ''
      if (Math.abs(dx) < stack.clientWidth * THROW) return springBack(card, dx, 0, clamp(dx / 50, -7, 7))
      // 拖走只是先放一放，排到最后面
      card.dataset.out = dx < 0 ? 'left' : 'right'
      queue.push(queue.shift()!)
      deal(card)
      bot.look(queue[0])
      setTimeout(deal, 260)
    },
  })
}

// ── 列表筛选 ──
function show(page: HTMLElement) {
  const flag = page.querySelector<HTMLElement>('[data-filter][aria-pressed="true"]')!.dataset.filter!
  for (const row of page.querySelectorAll<HTMLElement>('[data-flags]')) {
    row.hidden = flag !== 'all' && !row.dataset.flags!.split(' ').includes(flag)
  }
}

// ── 搜索：在这几封示例邮件和会话里找 ──
const query = $<HTMLInputElement>('query')
query.addEventListener('input', () => {
  const text = query.value.trim().toLowerCase()
  let found = 0
  for (const group of all('hits')) {
    const hits = [...pages.get(group.dataset.hits!)!.querySelectorAll<HTMLElement>('[data-flags]')].filter(
      (row) => text && pages.get(row.dataset.open!)!.textContent!.concat(row.textContent!).toLowerCase().includes(text)
    )
    group.replaceChildren(
      group.firstElementChild!,
      ...hits.map((row) => Object.assign(row.cloneNode(true) as HTMLElement, { hidden: false }))
    )
    group.hidden = !hits.length
    found += hits.length
  }
  $('search-tip').hidden = found > 0
  $('search-tip').textContent = text ? `${strings.none.replace('{q}', query.value.trim())}\n${strings.noneTip}` : strings.tip
})

// ── 问助手：备了几个问题，别的如实说答不了 ──
const talk: { answers: { q: string; step: string; a: string; sent?: string }[]; other: { step: string; a: string } } = JSON.parse(root.dataset.talk!)
const composer = $<HTMLFormElement>('composer')
let turn = 0

function fresh() {
  turn += 1
  bot.be({ pose: 'idle' })
  hop(() => {
    $('welcome').hidden = false
    $('conversation').hidden = true
    $('talk-title').textContent = strings.title
    seat('assistant')
  })
}
async function ask(text: string) {
  const mine = ++turn
  const known = talk.answers.find(({ q }) => q.toLowerCase() === text.toLowerCase())
  const { step, a } = known ? { ...known, a: (sent && known.sent) || known.a } : talk.other
  const answer = $('answer')
  hop(() => {
    $('welcome').hidden = true
    $('conversation').hidden = false
    $('talk-title').textContent = $('mine').textContent = text
    $('step-text').textContent = step
    answer.textContent = ''
    seat('talk')
  })
  if (!calm) {
    $('mine').animate([{ transform: 'translateY(16px)', opacity: 0 }, {}], { duration: 300, easing: EASE_OUT })
    bot.be({ pose: 'thinking' })
    await wait(1500)
    if (mine !== turn) return
  }
  $('step-text').textContent = ''
  // 先占好整段的高度，助手一次挪到位，字再一个个出来
  hop(() => (answer.textContent = a))
  bot.be({ pose: 'idle' })
  bot.look(answer)
  if (calm) return
  answer.style.minHeight = `${answer.offsetHeight}px`
  answer.ariaBusy = 'true'
  const letters = [...a]
  const pace = Math.ceil(letters.length / 60)
  for (let i = pace; i < letters.length + pace; i += pace) {
    answer.textContent = letters.slice(0, i).join('')
    await wait(24)
    if (mine !== turn) break
  }
  answer.style.minHeight = ''
  answer.ariaBusy = 'false'
  if (mine === turn) bot.smile()
}
composer.addEventListener('submit', (e) => {
  e.preventDefault()
  const input = composer.querySelector('input')!
  const text = input.value.trim()
  if (!text) return
  input.value = ''
  input.blur()
  void ask(text)
})

root.addEventListener('click', (e) => {
  const button = (e.target as Element).closest<HTMLElement>('button')
  if (!button) return
  const { tab: to, pick: choice, open, filter } = button.dataset
  if (to) {
    if (to !== root.dataset.page) go(to, FADE)
  } else if (choice) pick(button)
  else if (open) go(open, PUSH)
  else if (filter) {
    const page = button.closest<HTMLElement>('[data-name]')!
    for (const other of page.querySelectorAll('[data-filter]')) other.setAttribute('aria-pressed', String(other === button))
    show(page)
  } else if ('back' in button.dataset) go(tab, FADE)
  else if ('ask' in button.dataset) {
    below = root.dataset.page!
    fresh()
    go('assistant', RISE)
  } else if ('close' in button.dataset) {
    turn += 1
    bot.be({ pose: 'idle' })
    go(below, FADE)
  } else if ('fresh' in button.dataset) fresh()
  else if ('question' in button.dataset) void ask(button.textContent!.trim())
  else if ('undoTap' in button.dataset) {
    const back = undone
    commit = null
    closePill()
    back?.()
  } else if ('launch' in button.dataset) unlock()
})

// ── 开场：先占满一屏，再缩成「今日」里的小头像 ──
function unlock() {
  if (root.dataset.page === 'launch') go('today', { transform: 'scale(.94)', opacity: 0 })
}
stack.toggleAttribute('data-live', true)
new ResizeObserver(fit).observe(stack)
cards.forEach((card) => new ResizeObserver(fit).observe(card))
if (calm) seat('today')
else {
  root.dataset.page = 'launch'
  seat('launch')
  bot.onEnter(async () => {
    if (root.dataset.page !== 'launch') return
    await wait(700)
    bot.smile(900)
    await wait(900)
    unlock()
  })
}
