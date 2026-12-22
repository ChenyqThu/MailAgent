import type { ExpressionId, ShapeId } from '@meowsora/bloub-core'
import { ChevronDown } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { useState, type JSX, type ReactNode } from 'react'
import { AGENTS } from './agents'
import './agents-page.css'
import { Bot } from './Bot'
import { Reveal } from './Card'
import type { BotLook, BotState } from './types'

const SHAPE_NAMES: [ShapeId, string][] = [
  ['circle', '圆形'],
  ['pebble', '鹅卵石'],
  ['squircle', '圆角方'],
  ['capsule', '胶囊'],
  ['triangle', '三角'],
  ['hexagon', '六边形'],
  ['cloud', '云朵'],
  ['droplet', '水滴'],
  ['square', '方形'],
  ['diamond', '菱形'],
  ['pentagon', '五边形'],
  ['ghost', '幽灵'],
  ['jellyfish', '水母'],
  ['octopus', '章鱼']
]

const COLORS: [string, string][] = [
  ['#5583d0', '蓝'],
  ['#8a6cc8', '紫'],
  ['#d876a8', '粉'],
  ['#d4574e', '红'],
  ['#e36f3d', '橙'],
  ['#e5b63c', '黄'],
  ['#6da05b', '绿'],
  ['#4a9d97', '青'],
  ['#9a6a4f', '棕'],
  ['#98958c', '灰'],
  ['#f2efe6', '米白']
]

const EXPRESSIONS: [ExpressionId, string][] = [
  ['neutral', '平静'],
  ['surprised', '惊讶'],
  ['happy', '开心'],
  ['angry', '认真'],
  ['sad', '难过'],
  ['wary', '打量'],
  ['unimpressed', '无语'],
  ['sleepy', '困']
]

const STATES: [BotState, string][] = [
  ['resting', '待命'],
  ['checking', '查看中'],
  ['running', '执行中'],
  ['drafting', '写稿中'],
  ['waiting', '等我'],
  ['done', '完成'],
  ['stuck', '卡住'],
  ['error', '出错']
]

type Preset = Required<Pick<BotLook, 'shape' | 'color' | 'expression'>>

const PRESETS: [string, Preset][] = [
  ['蓝圆', { shape: 'circle', color: '#5583d0', expression: 'neutral' }],
  ['绿方', { shape: 'squircle', color: '#6da05b', expression: 'neutral' }],
  ['紫幽灵', { shape: 'ghost', color: '#8a6cc8', expression: 'neutral' }],
  ['青云', { shape: 'cloud', color: '#4a9d97', expression: 'neutral' }],
  ['黄六边', { shape: 'hexagon', color: '#e5b63c', expression: 'neutral' }],
  ['红三角', { shape: 'triangle', color: '#d4574e', expression: 'neutral' }],
  ['粉章鱼', { shape: 'octopus', color: '#d876a8', expression: 'surprised' }],
  ['橙石', { shape: 'pebble', color: '#e36f3d', expression: 'happy' }]
]

const samePreset = (look: BotLook, preset: Preset): boolean =>
  look.shape === preset.shape &&
  look.color === preset.color &&
  (look.expression ?? 'neutral') === preset.expression

function Option({
  name,
  on,
  onPick,
  children
}: {
  name: string
  on: boolean
  onPick: () => void
  children: ReactNode
}): JSX.Element {
  return (
    <button
      type="button"
      className="ag-opt"
      aria-label={name}
      title={name}
      aria-pressed={on}
      onClick={onPick}
    >
      {children}
    </button>
  )
}

function Editor({
  look,
  onChange
}: {
  look: BotLook
  onChange: (next: BotLook) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const edit = (patch: BotLook): void => onChange({ ...look, ...patch })
  const flat = look.style !== 'plush'
  const custom = !PRESETS.some(([, preset]) => samePreset(look, preset))
  // 换画法时重挂，毛绒贴图重新走一遍占位
  const art = flat ? 'flat' : 'plush'

  return (
    <section className="sec">
      <div className="flex ag-head">
        <h2 className="grow">形象</h2>
        <div className="seg" role="group" aria-label="风格">
          <button type="button" aria-pressed={flat} onClick={() => edit({ style: 'flat' })}>
            扁平
          </button>
          <button type="button" aria-pressed={!flat} onClick={() => edit({ style: 'plush' })}>
            毛绒
          </button>
        </div>
      </div>
      <div className="box ag-editor">
        <div className="flex ag-presets">
          <div className="ag-opts grow" role="group" aria-label="现成的形象">
            {PRESETS.map(([name, preset]) => (
              <Option
                key={name}
                name={name}
                on={samePreset(look, preset)}
                onPick={() => edit(preset)}
              >
                <Bot key={art} look={{ ...preset, style: look.style }} size={30} />
              </Option>
            ))}
          </div>
          <button
            type="button"
            className="btn quiet flex"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {custom ? '已自定义' : '自定义'}
            <ChevronDown size={14} className="a-chev" aria-hidden />
          </button>
        </div>

        <Reveal open={open}>
          <div className="ag-custom">
            <span className="s f3">形状</span>
            <div className="ag-opts ag-shapes" role="group" aria-label="形状">
              {SHAPE_NAMES.map(([id, name]) => (
                <Option
                  key={id}
                  name={name}
                  on={look.shape === id}
                  onPick={() => edit({ shape: id })}
                >
                  <Bot key={art} look={{ ...look, shape: id }} size={26} />
                </Option>
              ))}
            </div>

            <span className="s f3">颜色</span>
            <div className="sws ag-colors" role="group" aria-label="颜色">
              {COLORS.map(([hex, name]) => (
                <button
                  key={hex}
                  type="button"
                  aria-label={name}
                  title={name}
                  aria-pressed={look.color === hex}
                  style={{ background: hex }}
                  onClick={() => edit({ color: hex })}
                />
              ))}
            </div>

            <span className="s f3">表情</span>
            <div className="ag-opts" role="group" aria-label="表情">
              {EXPRESSIONS.map(([id, name]) => (
                <Option
                  key={id}
                  name={name}
                  on={(look.expression ?? 'neutral') === id}
                  onPick={() => edit({ expression: id })}
                >
                  <Bot key={art} look={{ ...look, expression: id }} size={30} />
                </Option>
              ))}
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  )
}

function States({ look }: { look: BotLook }): JSX.Element {
  const [active, setActive] = useState<BotState | null>(null)
  return (
    <section className="sec">
      <h2>它在不同时候的样子</h2>
      <div className="ag-states">
        {STATES.map(([state, name]) => (
          <button
            key={state}
            type="button"
            className="ag-state"
            onPointerEnter={() => setActive(state)}
            onPointerLeave={() => setActive(null)}
            onFocus={() => setActive(state)}
            onBlur={() => setActive(null)}
          >
            <Bot look={look} state={state} size={48} live={active === state} />
            <span className="xs f2">{name}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

export default function AgentsPage(): JSX.Element {
  const [selected, setSelected] = useState(AGENTS[0].id)
  const [looks, setLooks] = useState<Record<string, BotLook>>(() =>
    Object.fromEntries(AGENTS.map(({ id, look }) => [id, look]))
  )
  const reduced = useReducedMotion()
  const agent = AGENTS.find((a) => a.id === selected) ?? AGENTS[0]
  const look = looks[agent.id]
  const art = look.style ?? 'flat'

  return (
    <div className="agents">
      <div className="list ag-list">
        <div className="scroll">
          {AGENTS.map((a) => (
            <button
              key={a.id}
              type="button"
              className="row ag-row"
              aria-current={a.id === agent.id ? 'true' : undefined}
              onClick={() => setSelected(a.id)}
            >
              <Bot key={looks[a.id].style ?? 'flat'} look={looks[a.id]} size={24} />
              <span className="grow">
                <span className="ag-name cut">{a.name}</span>
                <span className="xs f3 ag-name cut">{a.role}</span>
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="main">
        <div className="pg">
          <motion.div
            key={agent.id}
            initial={{ opacity: 0, y: reduced ? 0 : 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          >
            <header className="ag-hero">
              <Bot key={art} look={look} size={96} live follow />
              <div className="grow">
                <h1 className="cut">{agent.name}</h1>
                <p className="f2">{agent.role}</p>
              </div>
            </header>
            <Editor
              look={look}
              onChange={(next) => setLooks((all) => ({ ...all, [agent.id]: next }))}
            />
            <States key={art} look={look} />
          </motion.div>
        </div>
      </div>
    </div>
  )
}
