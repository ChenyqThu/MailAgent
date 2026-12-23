/** 使用指南里的助手：看着指针，夜间睡觉，点一下换个样子。 */
import { createFigure, gazeAt, NEUTRAL } from '../landing/figure'
import { nextPreset, savedLook, saveLook } from '../landing/looks'
import { calm, wait } from '../landing/motion'
import { isNight, pour } from './night'

const button = document.querySelector<HTMLElement>('[data-helper]')!
const perch = button.querySelector<HTMLElement>('[data-perch]')!
const tip = document.querySelector<HTMLElement>('[data-helper-tip]')!
const names: Record<string, string> = JSON.parse(tip.dataset.names!)
const invite = tip.textContent!

const figure = createFigure(perch)
let look = savedLook()
let target: Element | { x: number; y: number } = document.querySelector('h1')!
let shown = ''

function perform() {
  const box = button.getBoundingClientRect()
  const night = isNight()
  const gaze = night ? null : gazeAt(target, { x: box.x + box.width / 2, y: box.y + box.height / 2 })
  const key = JSON.stringify([night, gaze])
  if (key === shown) return
  shown = key
  figure.show(night ? 'asleep' : 'idle', gaze ? { ...NEUTRAL, gaze } : NEUTRAL)
}

figure.wear(look)
perform()
new MutationObserver(perform).observe(document.documentElement, { attributeFilter: ['data-theme'] })

let frame = 0
if (!calm)
  addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType !== 'mouse') return
      target = { x: e.clientX, y: e.clientY }
      frame ||= requestAnimationFrame(() => {
        frame = 0
        if (button.getBoundingClientRect().bottom > 0) perform()
      })
    },
    { passive: true }
  )

let timer = 0
button.addEventListener('click', () => {
  const { id, ...next } = nextPreset(look)
  look = { ...look, ...next }
  saveLook(look)
  pour(button, () => {
    document.documentElement.dataset.color = look.color
    figure.wear(look)
    tip.textContent = names[id]
    tip.toggleAttribute('data-on', true)
  })
  clearTimeout(timer)
  timer = window.setTimeout(() => {
    tip.removeAttribute('data-on')
    timer = window.setTimeout(() => (tip.textContent = invite), 300)
  }, 1600)
})

/** 每次打开指南的第一页，它从面板后面升上来；之后翻页就直接在那儿 */
const SEEN = 'mailagent-guide-seen'
Promise.race([figure.readied, wait(1800)]).then(() => {
  button.toggleAttribute('data-ready', true)
  if (calm) return
  let seen = false
  try {
    seen = sessionStorage.getItem(SEEN) !== null
    sessionStorage.setItem(SEEN, '')
  } catch {}
  if (seen) perch.animate({ opacity: [0, 1] }, 140)
  else perch.animate({ transform: ['translateY(70%)', 'translateY(-4%)', 'none'] }, { duration: 620, easing: 'cubic-bezier(.22,1,.36,1)' })
})
