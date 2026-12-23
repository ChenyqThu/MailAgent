import { calm, clamp, EASE_OUT } from './motion'

export type Target = Element | { x: number; y: number } | null

const LID_CLOSED = 0.06
const EYE_HEIGHT = 132

/** 给一张 Bot.astro 的脸接上眼神和几个动作。只在看得见的时候跑动画帧。 */
export function createBot(svg: SVGSVGElement, first: Target = null) {
  const eyes = svg.querySelector('[data-eyes]')!
  const lids = [...svg.querySelectorAll('rect')]
  let target = first
  let gazeX = 0
  let gazeY = 0
  let lid = 1
  let lidTo = 1
  let visible = false

  function frame() {
    if (!visible) return
    const face = svg.getBoundingClientRect()
    let x = 0
    let y = 0
    if (target) {
      const r = target instanceof Element ? target.getBoundingClientRect() : null
      const at = r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : (target as DOMPoint)
      x = clamp((at.x - face.x - face.width * 0.58) / 420, -1, 1)
      y = clamp((at.y - face.y - face.height * 0.38) / 320, -1, 1)
    }
    gazeX += (x - gazeX) * 0.12
    gazeY += (y - gazeY) * 0.12
    lid += (lidTo - lid) * 0.38
    eyes.setAttribute(
      'transform',
      `translate(${(gazeX * 52 - 14).toFixed(1)} ${(gazeY * 40).toFixed(1)})`
    )
    const height = Math.max(12, EYE_HEIGHT * lid)
    for (const rect of lids) {
      rect.setAttribute('height', height.toFixed(1))
      rect.setAttribute('y', (Number(rect.dataset.y) - height / 2).toFixed(1))
    }
    requestAnimationFrame(frame)
  }

  let lidTimer = 0
  /** 眼皮合到 openness，过 ms 毫秒再睁开 */
  function squint(openness: number, ms: number) {
    if (calm) return
    lidTo = openness
    clearTimeout(lidTimer)
    lidTimer = window.setTimeout(() => (lidTo = 1), ms)
  }
  const blink = () => squint(LID_CLOSED, 110)

  if (!calm) {
    new IntersectionObserver(([entry]) => {
      const was = visible
      visible = entry.isIntersecting
      if (visible && !was) requestAnimationFrame(frame)
    }).observe(svg)
    const idle = () => {
      if (visible && lidTo === 1) blink()
      setTimeout(idle, 2600 + Math.random() * 2600)
    }
    setTimeout(idle, 2600)
  }

  const play = (frames: Keyframe[], duration: number, easing = EASE_OUT) => {
    if (!calm) svg.animate(frames, { duration, easing })
  }
  let smileTimer = 0

  return {
    svg,
    look(next: Target) {
      target = next
    },
    blink,
    squint,
    /** 被什么东西轻轻压了一下 */
    bob() {
      play(
        [{ transform: 'none' }, { transform: 'translateY(3.5%) scale(1.02,.97)' }, { transform: 'none' }],
        420
      )
    },
    /** 眯眼笑 */
    smile(ms = 1300) {
      svg.toggleAttribute('data-smile', true)
      play(
        [{ transform: 'none' }, { transform: 'translateY(-4%)', offset: 0.35 }, { transform: 'none' }],
        560
      )
      clearTimeout(smileTimer)
      smileTimer = window.setTimeout(() => {
        svg.removeAttribute('data-smile')
        lid = LID_CLOSED
      }, ms)
    },
    /** 摇头 */
    refuse() {
      svg.removeAttribute('data-smile')
      squint(0.5, 1100)
      play(
        [0, -3.2, 3, -2.4, 1.6, 0].map((x) => ({ transform: `translateX(${x}%) rotate(${x * 0.9}deg)` })),
        620,
        'ease-in-out'
      )
    },
  }
}

export type Bot = ReturnType<typeof createBot>
