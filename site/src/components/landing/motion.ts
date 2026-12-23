export const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
export const EASE_OUT = 'cubic-bezier(.22,1,.36,1)'

export const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

/** 松手后带一点回弹地回到原位 */
export function springBack(el: Element, x: number, y: number, rotate = 0): void {
  if (calm) return
  const frames = Array.from({ length: 40 }, (_, i) => {
    const t = (i / 39) * 0.7
    const k = Math.exp(-7 * t) * Math.cos(20 * t)
    return { transform: `translate(${x * k}px, ${y * k}px) rotate(${rotate * k}deg)` }
  })
  el.animate(frames, { duration: 700 })
}

interface DragHandlers {
  /** 返回 false 表示这次按下不算拖动 */
  start?(e: PointerEvent): boolean
  move(dx: number, dy: number): void
  end(dx: number, dy: number): void
}

const SLOP = 6

/** 只在水平方向拖开之后才接管指针，竖着滑还是滚动页面 */
export function draggable(el: HTMLElement, on: DragHandlers): void {
  el.addEventListener('pointerdown', (down) => {
    if (down.button !== 0 || on.start?.(down) === false) return
    let active = false
    const offset = (e: PointerEvent) => [e.clientX - down.clientX, e.clientY - down.clientY] as const
    const move = (e: PointerEvent) => {
      const [dx, dy] = offset(e)
      if (!active) {
        if (Math.abs(dx) < SLOP) return
        active = true
        el.setPointerCapture(down.pointerId)
        el.toggleAttribute('data-dragging', true)
      }
      on.move(dx, dy)
    }
    const stop = (e: PointerEvent) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', stop)
      el.removeEventListener('pointercancel', stop)
      if (!active) return
      el.removeAttribute('data-dragging')
      const [dx, dy] = e.type === 'pointercancel' ? [0, 0] : offset(e)
      on.end(dx, dy)
      // 拖动结束时浏览器还会补一个 click，别让它当成点了按钮
      const swallow = (click: Event) => {
        click.stopPropagation()
        click.preventDefault()
      }
      el.addEventListener('click', swallow, { capture: true, once: true })
      setTimeout(() => el.removeEventListener('click', swallow, true))
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', stop)
    el.addEventListener('pointercancel', stop)
  })
}
