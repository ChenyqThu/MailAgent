/**
 * 页面里的助手，用的就是产品 agent 头像那套素材（bloub）。
 *
 * 平时整页只有一个，follow.ts 带着它跟着滚动走；减少动效时每一屏各放一个不动的。
 * 每一屏通过 cast() 拿到自己的「戏份」，只有轮到这一屏时说的话才算数。
 */
import { BloubBot, EXPRESSIONS, type BotExpression, type ExpressionId } from '@meowsora/bloub'
import { PlushBot } from '@meowsora/bloub/plush'
import { COLORS, DEFAULT_LOOK, SHAPES, type Look } from './looks'
import { calm, clamp, EASE_OUT } from './motion'

export type Target = Element | { x: number; y: number } | null
type Pose = 'idle' | 'thinking' | 'wink' | 'asleep' | 'failed'
interface Mood {
  pose: Pose
  face: ExpressionId
  target: Target
}

/** 圆形身体在素材画布里的直径，也就是外层方框的边长 */
const BODY = SHAPES.circle.diameter
const FACES = new Map(EXPRESSIONS.map((face) => [face.id, face]))
const NEUTRAL: BotExpression = { ...FACES.get('neutral')!, gaze: { yaw: 12, pitch: 9, roll: -9 } }
const faceOf = (id: ExpressionId) => (id === 'neutral' ? NEUTRAL : FACES.get(id)!)
/** 扁平款没有睡着和摇头的动作，用表情代替；忙的时候转光环 */
const FLAT: Record<Pose, { state: 'idle' | 'swirl' | 'wink'; face?: ExpressionId }> = {
  idle: { state: 'idle' },
  thinking: { state: 'swirl' },
  wink: { state: 'wink' },
  asleep: { state: 'idle', face: 'sleepy' },
  failed: { state: 'idle', face: 'sad' },
}
const SWIRL = { cycle: [{ state: 'swirl', duration: 1.22 }] as const, playing: true }

function createFigure(host: HTMLElement) {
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
type Figure = ReturnType<typeof createFigure>

// ── 谁在台上 ──
const button = document.querySelector<HTMLElement>('[data-agent]')!
const body = button.querySelector<HTMLElement>('[data-body]')!
const only = calm ? null : createFigure(body)
const roles = new Map<string, { mood: Mood; own: Figure | null; entered: (() => void)[] }>()
let scene: string | null = null
let worn = DEFAULT_LOOK
let flash: { mood: Partial<Mood>; until: number } | null = null
let shown = ''

/** 视线：目标偏多少，头就转多少。公式和产品里跟随指针的那段一致 */
function gazeAt(target: Target, at: { x: number; y: number }) {
  if (!target) return null
  const box = target instanceof Element ? target.getBoundingClientRect() : null
  const to = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : (target as DOMPoint)
  const unit = (n: number) => Math.round(clamp(n, -1, 1) * 20) / 20
  const x = unit((to.x - at.x) / (innerWidth / 2))
  const y = unit((to.y - at.y) / (innerHeight / 2))
  return { yaw: x * 26, pitch: 4 - y * 20, roll: x * -6 }
}

function perform(role: { mood: Mood; own: Figure | null }, at?: { x: number; y: number }) {
  const mood = { ...role.mood, ...flash?.mood }
  const gaze = at ? gazeAt(mood.target, at) : null
  const key = JSON.stringify([mood.pose, mood.face, gaze])
  if (!calm && key === shown) return
  shown = key
  const face = faceOf(mood.face)
  ;(only ?? role.own)!.show(mood.pose, gaze ? { ...face, gaze } : face)
}

export function cast(name: string) {
  let role = roles.get(name)
  if (!role) {
    const perch = document.querySelector<HTMLElement>(`[data-scene="${name}"] [data-perch]`)!
    role = {
      mood: { pose: 'idle', face: 'neutral', target: null },
      own: calm ? createFigure(perch) : null,
      entered: [],
    }
    roles.set(name, role)
    role.own?.wear(worn)
  }
  const { mood, own, entered } = role
  const onStage = () => scene === name
  const act = (next: Partial<Mood>, ms: number) => {
    if (!calm && onStage()) flash = { mood: next, until: performance.now() + ms }
  }
  const move = (frames: Keyframe[], duration: number, easing = EASE_OUT) => {
    if (!calm && onStage()) body.animate(frames, { duration, easing })
  }
  return {
    /** 一直看着它，直到换下一个目标 */
    look(target: Target) {
      mood.target = target
    },
    /** 换一种状态，一直保持 */
    be(next: Partial<Omit<Mood, 'target'>>) {
      Object.assign(mood, next)
      if (own) perform(role)
    },
    /** 轮到这一屏的那一刻 */
    onEnter(run: () => void) {
      entered.push(run)
    },
    wink: () => act({ pose: 'wink' }, 1300),
    squint: (ms: number) => act({ face: 'unimpressed' }, ms),
    /** 被什么东西轻轻压了一下 */
    bob: () => move([{}, { transform: 'translateY(3.5%) scale(1.03,.96)' }, {}], 420),
    smile(ms = 1300) {
      act({ face: 'happy', target: null }, ms)
      move([{}, { transform: 'translateY(-5%) scale(.98,1.03)', offset: 0.35 }, {}], 560)
    },
    /** 摇头 */
    refuse() {
      act({ pose: 'failed' }, 1100)
      move(
        [0, -3.2, 3, -2.4, 1.6, 0].map((x) => ({ transform: `translateX(${x}%) rotate(${x * 0.9}deg)` })),
        620,
        'ease-in-out'
      )
    },
  }
}
export type Bot = ReturnType<typeof cast>

export const agent = {
  button,
  readied: only?.readied ?? Promise.resolve(),
  wear(look: Look) {
    worn = look
    only?.wear(look)
    for (const role of roles.values()) role.own?.wear(look)
  },
  enter(name: string) {
    scene = name
    flash = null
    roles.get(name)?.entered.forEach((run) => run())
  },
  /** follow.ts 每帧调一次，at 是助手现在在屏幕上的位置 */
  tick(now: number, at: { x: number; y: number }) {
    if (flash && now > flash.until) flash = null
    const role = scene && roles.get(scene)
    if (role) perform(role, at)
  },
}
