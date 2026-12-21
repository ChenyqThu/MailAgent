import * as React from 'react'
import { Check, Paperclip } from 'lucide-react'
import { ITEMS, type Item } from './fixtures'
import { fullDay } from './model'

export function Mark({
  text,
  terms,
  soft
}: {
  text: string
  terms: readonly string[]
  soft?: boolean
}): React.ReactElement {
  if (terms.length === 0) return <>{text}</>
  const re = new RegExp(
    `(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`,
    'gi'
  )
  return (
    <>
      {text.split(re).map((p, i) =>
        i % 2 ? (
          <mark key={i} className={soft ? 'sx-hit bg-transparent' : 'sx-mark'}>
            {p}
          </mark>
        ) : (
          p
        )
      )}
    </>
  )
}

export function Avatar({ name, size = 20 }: { name: string; size?: number }): React.ReactElement {
  return (
    <span
      className="inline-grid shrink-0 place-items-center rounded-full bg-ink-fg/[0.12] font-medium text-ink-fg-1"
      style={{ width: size, height: size, fontSize: size * 0.46 }}
      aria-hidden
    >
      {name.slice(0, 1)}
    </span>
  )
}

const SECOND: Partial<Record<Item['kind'], string>> = {
  mail: '回复',
  teams: '回复',
  person: '写邮件',
  file: '在访达中显示'
}

export function Preview({
  item,
  terms,
  onOpen
}: {
  item: Item
  terms: readonly string[]
  onOpen(label: string): void
}): React.ReactElement {
  const m = item.mail
  return (
    <article className="flex min-h-0 flex-1 flex-col" aria-label="预览">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-4 pt-5 scrollbar-thin">
        {item.kind === 'person' && (
          <div className="mb-3">
            <Avatar name={item.title} size={44} />
          </div>
        )}
        <h2
          className="text-[17px] font-semibold leading-6 text-ink-fg"
          style={{ textWrap: 'balance' }}
        >
          <Mark text={item.title} terms={terms} />
        </h2>
        <p className="mt-1 text-meta text-ink-fg-2">
          {item.kind === 'person'
            ? item.role
            : item.kind === 'file'
              ? `我的文档 / ${item.who}`
              : item.who}
          {item.date && <span className="ml-3 tabular-nums">{fullDay(item.date)}</span>}
        </p>

        {m && (
          <>
            <p className="mt-4 text-body leading-[23px] text-ink-fg-1">
              <Mark text={m.body} terms={terms} />
            </p>
            {m.file && (
              <p className="mt-3 flex items-center gap-1.5 text-meta text-ink-fg-1">
                <Paperclip
                  size={13}
                  strokeWidth={1.8}
                  className="shrink-0 text-ink-fg-2"
                  aria-hidden
                />
                <span className="truncate">
                  <Mark text={m.file} terms={terms} />
                </span>
              </p>
            )}
            {m.fileText && (
              <p className="mt-2 text-meta leading-5 text-ink-fg-2">
                <Mark text={m.fileText} terms={terms} />
              </p>
            )}
          </>
        )}
        {item.messages && (
          <div className="mt-4 space-y-3">
            {item.messages.map((x, i) => (
              <div key={i} className="flex gap-2.5">
                <Avatar name={x.who} size={24} />
                <div className="min-w-0">
                  <div className="text-meta text-ink-fg-2">{x.who}</div>
                  <div className="text-body text-ink-fg-1">
                    <Mark text={x.text} terms={terms} />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        {item.todos && (
          <>
            <p className="mt-4 text-body leading-[23px] text-ink-fg-1">
              <Mark text={item.text} terms={terms} />
            </p>
            <ul className="mt-4 space-y-2">
              {item.todos.map((x) => (
                <li
                  key={x.text}
                  className={`flex items-center gap-2.5 text-body ${x.done ? 'text-ink-fg-2' : 'text-ink-fg-1'}`}
                >
                  <span
                    className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border ${x.done ? 'border-transparent bg-ink-fg/[0.14]' : 'border-ink-fg-3'}`}
                  >
                    {x.done && <Check size={10} strokeWidth={2.6} aria-hidden />}
                  </span>
                  {x.text}
                </li>
              ))}
            </ul>
          </>
        )}
        {item.rows && (
          <table className="mt-4 w-full border-collapse text-meta tabular-nums">
            <tbody>
              {item.rows.map((r, i) => (
                <tr key={i} className={i === 0 ? 'text-ink-fg-2' : 'text-ink-fg-1'}>
                  {r.map((c, j) => (
                    <td
                      key={j}
                      className={`border-b border-ink-border-soft py-1.5 pr-3 ${j ? 'text-right' : ''}`}
                    >
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {item.kind === 'person' && (
          <div className="mt-5">
            <h3 className="mb-1 text-meta text-ink-fg-2">最近往来</h3>
            {ITEMS.filter((x) => x.who === item.title && x.date)
              .sort((a, b) => b.date!.localeCompare(a.date!))
              .slice(0, 5)
              .map((x) => (
                <button
                  key={x.id}
                  type="button"
                  onClick={() => onOpen(x.title)}
                  className="-mx-2 flex w-[calc(100%+16px)] items-baseline justify-between gap-3 rounded-md px-2 py-1.5 text-left text-body text-ink-fg-1 hover:bg-ink-fg/[0.05]"
                >
                  <span className="truncate">{x.title}</span>
                  <span className="shrink-0 text-meta tabular-nums text-ink-fg-2">
                    {fullDay(x.date!)}
                  </span>
                </button>
              ))}
          </div>
        )}
      </div>
      <div className="flex shrink-0 gap-2 px-6 pb-4">
        <button type="button" className="sx-btn" onClick={() => onOpen(item.title)}>
          打开
        </button>
        {SECOND[item.kind] && (
          <button
            type="button"
            className="sx-btn !bg-transparent !text-ink-fg-1 hover:!bg-ink-fg/[0.07]"
            onClick={() => onOpen(`${SECOND[item.kind]!}：${item.title}`)}
          >
            {SECOND[item.kind]}
          </button>
        )}
      </div>
    </article>
  )
}
