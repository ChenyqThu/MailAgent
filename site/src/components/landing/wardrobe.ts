/** 换装：点助手换下一个现成的形象，或者在最后一屏自己挑。底色从助手身上漫开。 */
import { agent } from './agent'
import { startFollowing } from './follow'
import { COLORS, DEFAULT_LOOK, LOOK_KEY, PRESETS, SHAPES, type Look } from './looks'
import { calm, wait } from './motion'

const root = document.documentElement
const tip = document.querySelector<HTMLElement>('[data-tip]')!
const names: Record<string, string> = JSON.parse(tip.dataset.names!)
const invite = tip.textContent!

function saved(): Look {
  try {
    const look = JSON.parse(localStorage.getItem(LOOK_KEY)!)
    if (look && look.shape in SHAPES && look.color in COLORS) return { ...look, style: look.style === 'flat' ? 'flat' : 'plush' }
  } catch {}
  return DEFAULT_LOOK
}

let look = saved()
const watchers: ((look: Look) => void)[] = []

/** 现在穿的，以及每次换装之后 */
export function onDress(run: (look: Look) => void) {
  watchers.push(run)
  run(look)
}

let settle: (() => void) | null = null
/** 每一屏铺一层新底色，从助手的位置圆形展开，铺满后再真正换掉变量 */
function pour(color: Look['color']) {
  settle?.()
  const done = () => (root.dataset.color = color)
  const from = agent.button.getBoundingClientRect()
  if (calm || !root.classList.contains('follow')) return void done()

  const x = from.x + from.width / 2
  const y = from.y + from.height / 2
  const layers = [...document.querySelectorAll<HTMLElement>('[data-ground]')].flatMap((el) => {
    const box = el.getBoundingClientRect()
    if (box.bottom < 0 || box.top > innerHeight) return []
    const layer = document.createElement('div')
    layer.className = 'pour'
    layer.dataset.ground = el.dataset.ground
    layer.dataset.color = color
    el.prepend(layer)
    const centre = `${x - box.x}px ${y - box.y}px`
    const reach = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
    layer.animate(
      { clipPath: [`circle(0px at ${centre})`, `circle(${reach}px at ${centre})`] },
      { duration: 780, easing: 'cubic-bezier(.3,.1,.2,1)', fill: 'both' }
    )
    return [layer]
  })
  const timer = setTimeout(() => settle?.(), 780)
  settle = () => {
    clearTimeout(timer)
    settle = null
    done()
    layers.forEach((layer) => layer.remove())
  }
}

export function dress(change: Partial<Look>) {
  const before = look
  look = { ...look, ...change }
  if (look.color !== before.color) pour(look.color)
  agent.wear(look)
  watchers.forEach((run) => run(look))
  try {
    localStorage.setItem(LOOK_KEY, JSON.stringify(look))
  } catch {}
}

let tipTimer = 0
function say(text: string, ms: number) {
  tip.textContent = text
  tip.toggleAttribute('data-on', true)
  clearTimeout(tipTimer)
  tipTimer = window.setTimeout(() => {
    tip.removeAttribute('data-on')
    tipTimer = window.setTimeout(() => (tip.textContent = invite), 300)
  }, ms)
}

agent.button.addEventListener('click', () => {
  const at = PRESETS.findIndex((p) => p.shape === look.shape && p.color === look.color)
  const next = PRESETS[(at + 1) % PRESETS.length]
  dress({ shape: next.shape, color: next.color })
  say(names[next.id], 1600)
})

agent.wear(look)
root.dataset.color = look.color
/** 贴图没到时等一小会儿，免得先闪一张没有毛的 */
export const dressed = Promise.race([agent.readied, wait(1800)]).then(startFollowing)

// 没换过装的人，开场之后提醒一次
if (!calm && !localStorage.getItem(LOOK_KEY)) {
  setTimeout(() => {
    if (!localStorage.getItem(LOOK_KEY) && scrollY < innerHeight / 2) say(invite, 4200)
  }, 7000)
}
