// iPhone 版的助手形象。build.mjs 把它和素材库打成一个文件，在系统自带的 JavaScript 里运行：
// 这里算出每一刻画什么，原生（ios/MailAgent/UI/Bot.swift）只照着画，
// 所以外形、动作、过渡和桌面版是同一份。

import { createPlayer, definedOptions, renderAvatar } from '@meowsora/bloub-core/runtime'
import { createPlushPlayer } from '@meowsora/bloub-plush/dist/player.js'
import { bodyImage, renderBody } from '@meowsora/bloub-plush/dist/body.js'
import { renderEye, renderLayer } from '@meowsora/bloub-plush/dist/layer.js'
import { tintPixels } from '@meowsora/bloub-plush/dist/tint.js'

import { bodyPlacement, orbitScale, silhouettePath } from '@shared/bot-avatar/body'
import { COLORS } from '@shared/bot-avatar/colors'
import { BOT_AVATAR_EXPRESSIONS, BOT_AVATAR_STYLES } from '@shared/bot-avatar/looks'
import { HOLD_STATES, POSE, STILL_AT, SWIRL_CYCLE, faceIn } from '@shared/bot-avatar/poses'
import { PRESETS, SWATCHES } from '@shared/bot-avatar/presets'
import { BOT_AVATAR_SHAPES } from '@shared/bot-avatar/shapes'
import { assistantAppearance } from '@shared/components/agents/agentAvatarIdentity'

/* global __NAMES__ -- 界面文案里各选项的名字，打包时填入 */

// ── 素材库要用到的那一点浏览器环境 ─────────────────────────────────────────

const waiting = new Map()
let ticket = 0
const nothing = () => {}
Object.assign(globalThis, {
  window: globalThis,
  document: {
    visibilityState: 'visible',
    addEventListener: nothing,
    removeEventListener: nothing
  },
  addEventListener: nothing,
  removeEventListener: nothing,
  requestAnimationFrame: (frame) => (waiting.set(++ticket, frame), ticket),
  cancelAnimationFrame: (id) => waiting.delete(id)
})

// ── 画面 ────────────────────────────────────────────────────────────────

const MIX = /^color-mix\(in srgb, #(\w{6}), #(\w{6}) ([\d.]+)%\)$/

function channels(hex) {
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16))
}

/** 混色在这里算好，原生只认十六进制颜色 */
function flatten(fill) {
  const mix = MIX.exec(fill)
  if (!mix) return fill
  const [from, to] = [channels(mix[1]), channels(mix[2])]
  const share = mix[3] / 100
  const value = (i) => Math.round(from[i] + (to[i] - from[i]) * share)
  return `#${[0, 1, 2].map((i) => value(i).toString(16).padStart(2, '0')).join('')}`
}

function node(tag, attributes, ...children) {
  const fill = attributes.fill === undefined ? undefined : flatten(attributes.fill)
  return [tag, { ...attributes, fill }, children.filter(Boolean)]
}

/** 素材在第几秒第一次完全闭上眼 */
const SHUT_AT = 1.481

/** 贴图用文件名指代，由原生加载 */
const FILES = new Proxy({}, { get: (_, file) => file })

class Avatar {
  update(options) {
    this.settling = !options.calm && (this.settling || (this.options?.state ?? options.state) !== options.state)
    if (this.options?.state !== options.state) this.since = undefined
    this.options = options
    this.blinking = false
    this.apply()
  }

  apply() {
    const { look, state, size, dark, paper, animated, calm } = this.options
    const { shape, color, style = 'flat', expression = 'neutral' } = look
    const moving = !calm && (this.settling || (animated && !HOLD_STATES.has(state)))
    const pose = POSE[state][style]
    const face = faceIn(state, expression)
    this.place = bodyPlacement(shape, size)
    this.props = definedOptions({
      size: this.place.canvas,
      shape,
      color: COLORS[color][dark ? 'dark' : 'light'],
      paper,
      state: pose,
      // 毛绒款传名字而不是整张脸时，素材会按尺寸自动放大眼睛
      expression: style === 'flat' || state === 'waiting' ? face : expression,
      frozenAt: moving ? undefined : STILL_AT[state],
      ...(pose === 'swirl' && { cycle: SWIRL_CYCLE, playing: true })
    })
    this.dirty = true
    if (this.style === style) return this.player.update(this.props)
    this.unmount?.()
    this.style = style
    this.player =
      style === 'flat' ? createPlayer(this.props) : createPlushPlayer(this.props, FILES)
    this.player.subscribe(() => (this.dirty = true))
    this.unmount = this.player.mount({})
  }

  /** 静态的形象换状态后也放完过渡，再停在认得出来的那一帧 */
  settle(now) {
    if (!this.settling) return
    this.since ??= now
    if (now - this.since < STILL_AT[this.options.state] * 1000) return
    this.settling = false
    this.apply()
  }

  /** 停着的形象眨一下眼。正在动的自己会眨 */
  blink() {
    this.blinking = this.props.frozenAt !== undefined
    this.blinkSince = undefined
  }

  /** 从停着的那一帧走到闭眼，再原路退回。首尾是同一帧，画面不跳 */
  wink(now) {
    if (!this.blinking) return
    this.blinkSince ??= now
    const { frozenAt } = this.props
    const gone = (now - this.blinkSince) / 1000
    const left = 2 * (SHUT_AT - frozenAt) - gone
    this.blinking = left > 0
    this.player.update({ ...this.props, frozenAt: frozenAt + Math.max(0, Math.min(gone, left)) })
    this.dirty = true
  }

  draw() {
    this.dirty = false
    const { shape } = this.options.look
    const { canvas, left, top } = this.place
    const [, , parts] = this.style === 'flat' ? this.flat() : this.plush()
    // 光环是顶层仅有的两个没有填充的组
    for (const [, attributes] of parts) {
      if (attributes.fill === 'none') attributes.transform = `scale(${orbitScale(shape)})`
    }
    return JSON.stringify({
      frame: [left, top, canvas, canvas],
      parts,
      // 贴图还没加载好时先画同色的剪影
      ...(this.style === 'plush' && { outline: silhouettePath(shape), ink: this.props.color })
    })
  }

  flat() {
    return renderAvatar(node, this.props, this.player, this.player.frame(), 'a', {})
  }

  plush() {
    const { view, frame } = this.player.frame()
    const body = (props) => renderBody(node, props, 'a', () => bodyImage(node, props.change.after))
    const layer = (context) => renderLayer(node, context, view, body, (eye) => renderEye(node, eye))
    return renderAvatar(node, view.avatar, this.player, frame, 'a', {}, layer)
  }
}

// ── 原生调用的接口 ─────────────────────────────────────────────────────────

const avatars = new Map()
const named = (ids, names) => ids.map((id) => ({ id, name: names[id] }))

globalThis.bloub = {
  set(id, options) {
    if (!avatars.has(id)) avatars.set(id, new Avatar())
    avatars.get(id).update(JSON.parse(options))
  },

  drop(id) {
    avatars.get(id)?.unmount()
    avatars.delete(id)
  },

  blink: (id) => avatars.get(id)?.blink(),

  /** 和 set 分两次调用：毛绒款换贴图要等 set 返回以后才生效 */
  draw: (id) => avatars.get(id).draw(),

  /** 走到这一刻（毫秒），返回画面变了的形象 */
  tick(now) {
    const frames = [...waiting.values()]
    waiting.clear()
    for (const frame of frames) frame(now)
    for (const avatar of avatars.values()) {
      avatar.settle(now)
      avatar.wink(now)
    }
    return [...avatars].filter(([, avatar]) => avatar.dirty).map(([id]) => id)
  },

  /** 还有没有形象在动 */
  busy: () => waiting.size > 0 || [...avatars.values()].some((avatar) => avatar.blinking),

  /** 灰色贴图着色用的四张对照表：红、绿、蓝、透明度 */
  tint(hex, part) {
    const grays = Uint8ClampedArray.from({ length: 1024 }, (_, i) => (i % 4 === 3 ? 255 : i >> 2))
    const alphas = Uint8ClampedArray.from({ length: 1024 }, (_, i) => (i % 4 === 3 ? i >> 2 : 0))
    tintPixels(grays, hex, part)
    tintPixels(alphas, hex, part)
    const table = (pixels, channel) => Array.from({ length: 256 }, (_, i) => pixels[i * 4 + channel])
    return [table(grays, 0), table(grays, 1), table(grays, 2), table(alphas, 3)]
  },

  /** 后端存的头像怎么画：没配置过就是官方形象，旧形状名换成现在的 */
  appearance: (avatar) => JSON.stringify(assistantAppearance(JSON.parse(avatar))),

  choices: JSON.stringify({
    styles: named(BOT_AVATAR_STYLES, __NAMES__.styleNames),
    presets: PRESETS.map(({ id, look }) => ({ id, name: __NAMES__.presetNames[id], look })),
    shapes: named(BOT_AVATAR_SHAPES, __NAMES__.shapeNames),
    colors: SWATCHES.map((id) => ({ id, name: __NAMES__.colorNames[id], ...COLORS[id] })),
    expressions: named(BOT_AVATAR_EXPRESSIONS, __NAMES__.expressionNames),
    states: named(Object.keys(POSE), __NAMES__.stateNames)
  })
}
