/**
 * 首页里的助手什么时候在哪一屏、做什么。
 *
 * 平时整页只有一个，follow.ts 带着它跟着滚动走；减少动效时每一屏各放一个不动的。
 * 每一屏通过 cast() 拿到自己的「戏份」，只有轮到这一屏时说的话才算数。
 */
import type { ExpressionId } from '@meowsora/bloub'
import { createFigure, faceOf, gazeAt, type Figure, type Pose, type Target } from './figure'
import { DEFAULT_LOOK, type Look } from './looks'
import { calm, EASE_OUT } from './motion'

interface Mood {
  pose: Pose
  face: ExpressionId
  target: Target
}

// ── 谁在台上 ──
const button = document.querySelector<HTMLElement>('[data-agent]')!
const body = button.querySelector<HTMLElement>('[data-body]')!
const only = calm ? null : createFigure(body)
const roles = new Map<string, { mood: Mood; own: Figure | null; entered: (() => void)[] }>()
let scene: string | null = null
let worn: Look = DEFAULT_LOOK
let flash: { mood: Partial<Mood>; until: number } | null = null
let shown = ''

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
