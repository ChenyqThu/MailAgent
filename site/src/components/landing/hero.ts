import { createBot } from './bot'
import { initDeck, type Letter } from './deck'
import { calm, EASE_OUT, wait } from './motion'

const hero = document.querySelector<HTMLElement>('[data-hero]')!
const stage = hero.querySelector<HTMLElement>('[data-stage]')!
const face = hero.querySelector<HTMLElement>('[data-face]')!
const ui = hero.querySelector<HTMLElement>('[data-deck]')!
const notes = [...hero.querySelectorAll<HTMLElement>('[data-note]')]
const letterEl = hero.querySelector<SVGElement>('[data-letter]')!
const bot = createBot(hero.querySelector('.hero-bot')!)

/** 助手在窗口上沿的横向位置，和样式里的 --cx 是同一个值 */
const centre = () => parseFloat(getComputedStyle(stage).getPropertyValue('--cx')) / 100

// ── 信封和窗口是同一条轮廓：open=1 是敞着口的信封，open=0 是窗口的直边 ──
let open = 0
function outline(value: number) {
  open = value
  if (value === 0) {
    face.style.clipPath = ''
    return
  }
  const w = stage.clientWidth
  const h = face.clientHeight
  const c = w * centre()
  const r = 14 + 24 * value
  const depth = value * Math.min(w * 0.16, h * 0.4)
  const soft = Math.max(0.01, value * Math.min(64, w * 0.07))
  const left = depth * (1 - soft / (c - r))
  const right = depth * (1 - soft / (w - r - c))
  face.style.clipPath = `path("M0 ${r}Q0 0 ${r} 0L${c - soft} ${left}Q${c} ${depth} ${c + soft} ${right}L${w - r} 0Q${w} 0 ${w} ${r}V${h}H0Z")`
}
function morph(to: number, ms: number, onStep?: (value: number) => void) {
  if (calm) return Promise.resolve()
  const from = open
  const begin = performance.now()
  return new Promise<void>((done) => {
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, now - begin) / ms)
      const value = t === 1 ? to : from + (to - from) * (1 - (1 - t) ** 4)
      outline(value)
      onStep?.(value)
      if (t < 1) requestAnimationFrame(step)
      else done()
    }
    requestAnimationFrame(step)
  })
}
new ResizeObserver(() => outline(open)).observe(stage)

// ── 等着发的那封信：举在窗口上沿，倒计时走完才飞走 ──
const HELD = 'translate(-186%, -70%) rotate(-7deg)'
const TUCKED = 'translate(-186%, 30%) rotate(0deg)'
const show = (el: HTMLElement | SVGElement, on: boolean) =>
  (el.style.visibility = on ? 'visible' : '')
const letter: Letter = {
  hold() {
    if (calm) return
    show(letterEl, true)
    letterEl.style.transform = HELD
    letterEl.animate([{ transform: TUCKED }, { transform: HELD }], { duration: 620, easing: EASE_OUT })
    void morph(0.16, 180).then(() => morph(0, 420))
    bot.bob()
    bot.look(letterEl)
    setTimeout(() => bot.look(deck.front()), 900)
  },
  async release() {
    if (calm) return
    bot.look(letterEl)
    const away = `translate(${stage.clientWidth * 0.26}px, ${-stage.offsetTop - 200}px) rotate(18deg) scale(.8)`
    await letterEl.animate(
      [
        { transform: HELD },
        { transform: 'translate(-194%, -50%) rotate(-12deg)', offset: 0.26, easing: 'cubic-bezier(.5,0,.3,1)' },
        { transform: away },
      ],
      { duration: 1000 }
    ).finished
    show(letterEl, false)
  },
  cancel() {
    if (calm) return
    letterEl.animate([{ transform: HELD }, { transform: TUCKED }], {
      duration: 300,
      easing: 'ease-in',
    }).onfinish = () => show(letterEl, false)
  },
}
const deck = initDeck(ui, bot, letter)

// ── 开场，约 3 秒 ──
async function intro() {
  const card = ui.querySelector<HTMLElement>('[data-card]')!
  outline(1)
  face.style.background = '#fff'
  ui.style.opacity = '0'
  document.documentElement.classList.remove('intro')
  bot.svg.animate(
    [
      { transform: 'translateY(64%)' },
      { transform: 'translateY(-4%)', offset: 0.7 },
      { transform: 'none' },
    ],
    { duration: 900, easing: EASE_OUT }
  )
  await wait(420)

  const scale = Math.min(1, stage.clientWidth / 1100)
  const from = [-330, 150, -90].map((x) => x * scale)
  const land = [-34, 30, 0]
  const tilt = [-14, 12, -6]
  await Promise.all(
    notes.map(async (note, i) => {
      await wait(i * 430)
      bot.look(note)
      show(note, true)
      await note.animate(
        [
          { transform: `translate(${from[i]}px, ${-stage.offsetTop - 90}px) rotate(${tilt[i]}deg)` },
          { transform: `translate(${land[i]}px, -150px) rotate(${-tilt[i] / 2}deg)`, offset: 0.62 },
          { transform: `translate(${land[i]}px, 130px)` },
        ],
        { duration: 880, easing: 'cubic-bezier(.45,.05,.6,1)' }
      ).finished
      show(note, false)
      bot.bob()
    })
  )

  bot.look(card)
  bot.squint(0.06, 220)
  await wait(160)
  void morph(0, 820, (value) => {
    if (value < 0.5) face.style.background = ''
    ui.style.opacity = String(Math.max(0, 1 - value * 2.4))
  })
  await wait(260)
  card.animate([{ transform: 'translateY(54px) scale(.97)', opacity: 0 }, { opacity: 1 }], {
    duration: 620,
    easing: EASE_OUT,
    fill: 'backwards',
  })
}

if (document.documentElement.classList.contains('intro')) void intro()
else bot.look(deck.front())

// 指针在首屏里动的时候看指针，停下来就看回手上的卡
let idle = 0
hero.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse') return
  bot.look({ x: e.clientX, y: e.clientY })
  clearTimeout(idle)
  idle = window.setTimeout(() => bot.look(deck.front()), 1600)
})

const copy = hero.querySelector<HTMLButtonElement>('[data-copy]')!
copy.addEventListener('click', async () => {
  await navigator.clipboard.writeText(copy.dataset.copy!)
  copy.textContent = copy.dataset.copied!
})
