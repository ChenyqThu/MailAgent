/**
 * 助手的身体，用的就是产品 agent 头像那套素材（bloub）：画法、形状、颜色、表情和视线。
 * 首页和使用指南都用它；首页里它什么时候在哪一屏、做什么，在 agent.ts。
 */
import { BloubBot, EXPRESSIONS, type BotExpression, type ExpressionId } from '@meowsora/bloub'
import { PlushBot } from '@meowsora/bloub/plush'
import { COLORS, DEFAULT_LOOK, SHAPES, type Look } from './looks'
import { calm, clamp } from './motion'

export type Target = Element | { x: number; y: number } | null
export type Pose = 'idle' | 'thinking' | 'wink' | 'asleep' | 'failed'

/** 圆形身体在素材画布里的直径，也就是外层方框的边长 */
const BODY = SHAPES.circle.diameter
const FACES = new Map(EXPRESSIONS.map((face) => [face.id, face]))
export const NEUTRAL: BotExpression = { ...FACES.get('neutral')!, gaze: { yaw: 12, pitch: 9, roll: -9 } }
export const faceOf = (id: ExpressionId) => (id === 'neutral' ? NEUTRAL : FACES.get(id)!)
/** 扁平款没有睡着和摇头的动作，用表情代替；忙的时候转光环 */
const FLAT: Record<Pose, { state: 'idle' | 'swirl' | 'wink'; face?: ExpressionId }> = {
  idle: { state: 'idle' },
  thinking: { state: 'swirl' },
  wink: { state: 'wink' },
  asleep: { state: 'idle', face: 'sleepy' },
  failed: { state: 'idle', face: 'sad' },
}
const SWIRL = { cycle: [{ state: 'swirl', duration: 1.22 }] as const, playing: true }

export function createFigure(host: HTMLElement) {
  const fit = document.createElement('span')
  fit.className = 'fit'
  host.replaceChildren(fit)
  const still = calm ? { frozenAt: 1 } : {}
  let look = DEFAULT_LOOK
  let bot: PlushBot | BloubBot | undefined
  let pose: Pose = 'idle'
  let face = NEUTRAL

  /** 贴图是异步解码的，第一张身体画出来才算准备好 */
  let ready!: () => void
  const readied = new Promise<void>((done) => (ready = done))
  fit.addEventListener(
    'load',
    (e) => {
      const el = e.target as Element
      if (el.tagName === 'image' && !el.closest('[visibility="hidden"]')) ready()
    },
    true
  )

  function draw() {
    const color = COLORS[look.color].ink
    const { shape } = look
    if (look.style === 'plush') {
      const props = { ...still, shape, color, state: pose, expression: face, size: 320 }
      if (bot instanceof PlushBot) bot.update(props)
      else bot = new PlushBot({ target: fit, ...props })
    } else {
      const flat = FLAT[pose]
      const props = {
        ...still,
        shape,
        color,
        paper: '#fff',
        size: 320,
        state: flat.state,
        expression: flat.face ? faceOf(flat.face) : face,
        cycle: undefined,
        playing: undefined,
        ...(flat.state === 'swirl' && SWIRL),
      }
      if (bot instanceof BloubBot) bot.update(props)
      else bot = new BloubBot({ target: fit, ...props })
      ready()
    }
  }

  return {
    readied,
    show(nextPose: Pose, nextFace: BotExpression) {
      pose = nextPose
      face = nextFace
      draw()
    },
    wear(next: Look) {
      const swap = bot && next.style !== look.style
      look = next
      const { diameter, x, y } = SHAPES[look.shape]
      const k = BODY / diameter
      fit.style.transform = `scale(${k.toFixed(3)}) translate(${((-x / BODY) * 100).toFixed(2)}%, ${((-y / BODY) * 100).toFixed(2)}%)`
      if (swap) {
        bot!.destroy()
        bot = undefined
        if (!calm) host.animate([{ scale: 0.8 }, { scale: 1 }], { duration: 520, easing: 'cubic-bezier(.3,1.8,.5,1)' })
      }
      draw()
    },
  }
}
export type Figure = ReturnType<typeof createFigure>

/** 视线：目标偏多少，头就转多少。公式和产品里跟随指针的那段一致 */
export function gazeAt(target: Target, at: { x: number; y: number }) {
  if (!target) return null
  const box = target instanceof Element ? target.getBoundingClientRect() : null
  const to = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : (target as DOMPoint)
  const unit = (n: number) => Math.round(clamp(n, -1, 1) * 20) / 20
  const x = unit((to.x - at.x) / (innerWidth / 2))
  const y = unit((to.y - at.y) / (innerHeight / 2))
  return { yaw: x * 26, pitch: 4 - y * 20, roll: x * -6 }
}
