/** 11:00：三张纸片从不同远近飞进事项页，进度由滚动决定，往回滚就飞出来。 */
import { cast } from './agent'
import { onProgress } from './follow'
import { calm, clamp, EASE_OUT } from './motion'

const root = document.querySelector<HTMLElement>('[data-matter]')!
const scraps = [...root.querySelectorAll<HTMLElement>('[data-scrap]')]
const panel = root.querySelector<HTMLElement>('[data-panel]')!
const slots = [...root.querySelectorAll<HTMLElement>('[data-slot]')]
const stage = root.querySelector<HTMLElement>('[data-stage]')!
const holder = root.querySelector<HTMLElement>('[data-holder]')!
const bot = cast('matter')
bot.look(slots[1])

/** 起点：相对整屏的位置、歪多少、离得多近（越近越大，动得也越快） */
const WIDE = [
  { x: 0.74, y: 0.13, tilt: 7, near: 1.12 },
  { x: 0.05, y: 0.15, tilt: -8, near: 0.94 },
  { x: 0.55, y: 0.9, tilt: -5, near: 1.26 },
]
/** 窄屏上纸片挨着面板四周放，别盖住上面的文字 */
const NARROW = [
  { x: 1, y: 190, tilt: 6, near: 1 },
  { x: 0, y: -56, tilt: -6, near: 0.92 },
  { x: 0.7, y: 400, tilt: -4, near: 1.06 },
]
const pinned = () => getComputedStyle(stage).position === 'sticky'
const STARTS = [0.06, 0.28, 0.5]
const FLIGHT = 0.3
const smooth = (t: number) => t * t * (3 - 2 * t)

let drawn = -1
function draw(progress: number) {
  if (Math.abs(progress - drawn) < 0.0005) return
  drawn = progress
  const frame = stage.getBoundingClientRect()
  const wide = pinned()
  const top = panel.getBoundingClientRect().y - frame.y
  let flying: HTMLElement | null = null
  scraps.forEach((scrap, i) => {
    const from = (wide ? WIDE : NARROW)[i]
    const t = clamp((progress - STARTS[i]) / FLIGHT, 0, 1)
    const e = smooth(t)
    const slot = slots[i].getBoundingClientRect()
    const w = scrap.offsetWidth
    const h = scrap.offsetHeight
    // 还没轮到时也在慢慢飘，近的飘得快
    const float = (0.5 - progress) * 90 * (from.near - 0.6)
    const x0 = Math.min(frame.width * from.x, frame.width - w - 12)
    const y0 = wide ? frame.height * from.y - h / 2 + float : top + from.y
    const x1 = slot.x - frame.x - w * 0.32
    const y1 = slot.y - frame.y + slot.height / 2 - h / 2
    const x = x0 + (x1 - x0) * e
    const y = y0 + (y1 - y0) * e - Math.sin(Math.PI * e) * 46
    const scale = from.near + (0.36 - from.near) * e
    scrap.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) rotate(${(from.tilt * (1 - e)).toFixed(1)}deg) scale(${scale.toFixed(3)})`
    scrap.style.opacity = String(Math.min(clamp((1 - t) / 0.16, 0, 1), wide ? 1 : clamp(progress / 0.05, 0, 1)))
    scrap.style.visibility = t < 1 ? 'visible' : 'hidden'
    if (t > 0 && t < 1) flying = scrap
    const empty = t < 0.94
    if (empty !== 'empty' in slots[i].dataset) {
      slots[i].toggleAttribute('data-empty', empty)
      if (!empty) bot.bob()
    }
  })
  const all = progress >= STARTS[2] + FLIGHT
  if (all !== !('pending' in holder.dataset)) {
    holder.toggleAttribute('data-pending', !all)
    if (all) {
      holder.animate([{ transform: 'scale(1.12)' }, {}], { duration: 520, easing: EASE_OUT })
      bot.look(holder)
      bot.wink()
    }
  }
  if (!all) bot.look(flying ?? scraps.find((_, i) => progress < STARTS[i]) ?? slots[1])
}

if (!calm) {
  slots.forEach((slot) => slot.toggleAttribute('data-empty', true))
  holder.toggleAttribute('data-pending', true)
  onProgress('matter', draw)
  addEventListener('resize', () => (drawn = -1))

  // 不钉住的时候：走到这一屏自己放一遍
  let played = false
  bot.onEnter(() => {
    if (played || pinned()) return
    played = true
    const begin = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, now - begin) / 3600)
      draw(t)
      if (t < 1) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
}
