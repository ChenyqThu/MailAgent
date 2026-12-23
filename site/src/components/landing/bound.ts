import { createBot } from './bot'
import { calm, draggable, EASE_OUT, springBack } from './motion'

const root = document.querySelector<HTMLElement>('[data-bound]')!
const line = root.querySelector<HTMLElement>('[data-line]')!
const skip = root.querySelector<HTMLElement>('[data-skip]')!
// 平时看着正在说的那句话
const bot = createBot(root.querySelector('.bound-bot')!, line)
const lane = (name: string) => root.querySelector<HTMLElement>(`[data-lane="${name}"]`)!
const moves = [...root.querySelectorAll<HTMLElement>('[data-careful]')]
const always = [...root.querySelectorAll<HTMLElement>('[data-always]')]

function say(text: string) {
  line.textContent = text
  if (!calm) {
    line.animate([{ opacity: 0, transform: 'translateY(8px)' }, {}], { duration: 320, easing: EASE_OUT })
  }
}

function setLevel(careful: boolean) {
  const rows = [...moves, ...always]
  const before = rows.map((el) => el.getBoundingClientRect())
  for (const el of moves) {
    const target = careful ? el.dataset.careful! : 'do'
    // 一直要问的那几条压在最下面
    if (target === 'ask') lane('ask').insertBefore(el, always[0])
    else lane(target).append(el)
  }
  skip.hidden = !careful
  if (calm) return

  let order = 0
  rows.forEach((el, i) => {
    const now = el.getBoundingClientRect()
    const x = before[i].x - now.x
    const y = before[i].y - now.y
    if (!x && !y) return
    const crossing = Math.abs(x) > 1
    el.animate(
      crossing
        ? [
            { transform: `translate(${x}px, ${y}px)`, zIndex: 3 },
            { transform: `translate(${x * 0.45}px, ${y * 0.45 - 18}px) rotate(${x > 0 ? 3 : -3}deg)`, boxShadow: '0 12px 24px -10px rgb(70 20 0 / .5)', offset: 0.4 },
            { transform: 'none', zIndex: 3 },
          ]
        : [{ transform: `translate(0, ${y}px)` }, { transform: 'none' }],
      { duration: 560, delay: crossing ? order++ * 55 : 0, easing: EASE_OUT, fill: 'backwards' }
    )
  })
}

root.addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement
  const careful = input.value === 'careful'
  setLevel(careful)
  say(input.dataset.says!)
  bot.look(moves[2])
  if (careful) bot.squint(0.6, 900)
  else bot.smile()
  setTimeout(() => bot.look(line), 1400)
})

// ── 一直要问的那几条：拖不动，像拴着皮筋 ──
const PULL = 130
const stretch = (d: number) => Math.sign(d) * PULL * (1 - Math.exp(-Math.abs(d) / (PULL * 1.6)))

for (const item of always) {
  const chip = item.querySelector<HTMLElement>('button')!
  const refuse = () => {
    bot.look(line)
    bot.refuse()
    say(chip.dataset.says!)
  }
  chip.addEventListener('click', () => {
    springBack(chip, -26, 0)
    refuse()
  })
  draggable(chip, {
    move(dx, dy) {
      chip.style.transform = `translate(${stretch(dx)}px, ${stretch(dy)}px) rotate(${stretch(dx) / 40}deg)`
      bot.look(chip)
    },
    end(dx, dy) {
      chip.style.transform = ''
      springBack(chip, stretch(dx), stretch(dy), stretch(dx) / 40)
      refuse()
    },
  })
}
