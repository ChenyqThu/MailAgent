import { Check, ChevronDown, CircleHelp, Hand, Send, type LucideIcon } from 'lucide-react'
import { motion } from 'motion/react'
import type { JSX } from 'react'
import { AGENTS } from './agents'
import { Bot } from './Bot'
import { ALWAYS_ASK, LEVELS, RULES, type Level } from './data'
import { setAgentLevel, setLevel, useStore } from './store'

const RULE_ICON: Record<string, LucideIcon> = { do: Check, tap: Hand, send: Send, ask: CircleHelp }

export function Settings(): JSX.Element {
  const { level, agentLevel } = useStore()
  return (
    <div className="main">
      <div className="pg">
        <h1>放手程度</h1>
        <p className="s f2">能撤回的直接做，撤不回的才问你。</p>

        <div className="a-levels" role="radiogroup" aria-label="放手程度">
          {LEVELS.map((l) => (
            <label key={l.id} className="a-level">
              <input
                type="radio"
                name="level"
                checked={level === l.id}
                onChange={() => setLevel(l.id)}
              />
              <span>
                <span className="b">{l.name}</span>
                <span className="s f2">{l.text}</span>
              </span>
            </label>
          ))}
        </div>

        <section className="sec">
          <h2>这一档会怎么做</h2>
          <ul className="a-rules s">
            {RULES.map((r) => {
              const [kind, text] = r.by[level]
              const Icon = RULE_ICON[kind]
              return (
                <li key={r.action}>
                  <span>{r.action}</span>
                  <motion.span
                    key={text}
                    className={kind === 'ask' ? undefined : 'f2'}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                  >
                    <Icon size={14} />
                    {text}
                  </motion.span>
                </li>
              )
            })}
          </ul>
        </section>

        <section className="sec">
          <h2>任何一档都要问你</h2>
          <ul className="a-always s f2">
            {ALWAYS_ASK.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </section>

        <section className="sec">
          <h2>单独设置</h2>
          <ul className="a-each">
            {AGENTS.map((a) => (
              <li key={a.id}>
                <Bot look={a.look} size={24} />
                <span className="grow">
                  <span>{a.name}</span> <span className="s f3">{a.role}</span>
                </span>
                <label className="a-select s f2">
                  <select
                    aria-label={`${a.name}的放手程度`}
                    value={agentLevel[a.id] ?? ''}
                    onChange={(e) =>
                      setAgentLevel(a.id, (e.target.value || undefined) as Level | undefined)
                    }
                  >
                    <option value="">跟随总设置</option>
                    {LEVELS.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={14} />
                </label>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  )
}
