import { SHAPES } from '@meowsora/bloub-core'
import type { JSX } from 'react'
import { Bot } from './Bot'
import type { BotLook, BotState } from './types'

const SIZES = [16, 20, 24, 32, 48]
const STATE_SIZES = [20, 32, 56]
const STATES: BotState[] = [
  'resting',
  'checking',
  'running',
  'drafting',
  'waiting',
  'done',
  'stuck',
  'error'
]
const COLORS = [
  '#5583d0',
  '#8a6cc8',
  '#d876a8',
  '#d4574e',
  '#e36f3d',
  '#e5b63c',
  '#6da05b',
  '#4a9d97',
  '#9a6a4f',
  '#98958c',
  '#f2efe6'
]

const style = new URLSearchParams(location.search).get('style') === 'plush' ? 'plush' : 'flat'
const LOOKS: [string, BotLook][] = SHAPES.map((s, i) => [
  s.id,
  { style, shape: s.id, color: COLORS[i % COLORS.length] }
])
const STATE_LOOKS = LOOKS.map(([, look]) => look)

const cell = { width: 72, display: 'grid', placeItems: 'center', height: 72 } as const

const LIVE_STATES: BotState[] = ['resting', 'running', 'checking', 'waiting']

/** 量开销用：60 个静态加若干个在动的 */
export function BotPerf({ live }: { live: number }): JSX.Element {
  return (
    <div style={{ padding: 16, display: 'flex', flexWrap: 'wrap', gap: 24, maxWidth: 640 }}>
      {LIVE_STATES.slice(0, live).map((state) => (
        <Bot key={state} look={STATE_LOOKS[0]} state={state} size={48} live />
      ))}
      {Array.from({ length: 60 }, (_, i) => (
        <Bot
          key={i}
          look={LOOKS[i % LOOKS.length][1]}
          state={STATES[i % STATES.length]}
          size={24}
        />
      ))}
    </div>
  )
}

export function BotSheet({ only }: { only: string }): JSX.Element {
  return (
    <div style={{ padding: 16, background: 'var(--canvas)', color: 'var(--fg)' }}>
      {only !== 'states' && (
        <div id="shapes" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          {[LOOKS.slice(0, 7), LOOKS.slice(7)].map((half, h) => (
            <div key={h}>
              {half.map(([name, look]) => (
                <div key={name} style={{ display: 'flex', alignItems: 'center', height: 60 }}>
                  <span className="xs f3" style={{ width: 72 }}>
                    {name}
                  </span>
                  {SIZES.map((size) => (
                    <span key={size} style={cell}>
                      <span style={{ outline: '1px dashed var(--line)', lineHeight: 0 }}>
                        <Bot look={look} size={size} />
                      </span>
                    </span>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      {only !== 'shapes' && (
        <div id="states">
          <div style={{ display: 'flex' }}>
            {STATES.map((s) => (
              <span key={s} className="xs f3" style={{ width: 88, textAlign: 'center' }}>
                {s}
              </span>
            ))}
          </div>
          {STATE_SIZES.map((size) =>
            STATE_LOOKS.map((look, i) => (
              <div key={`${size}-${i}`} style={{ display: 'flex' }}>
                {STATES.map((state) => (
                  <span key={state} style={{ ...cell, width: 88 }}>
                    <Bot look={look} size={size} state={state} title={state} />
                  </span>
                ))}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}
