import * as React from 'react'
import {
  AppWindow,
  Briefcase,
  ChevronRight,
  FileText,
  Mail as MailIcon,
  MessageSquare,
  Search,
  Sparkles,
  X
} from 'lucide-react'
import {
  GLOBAL_COMMANDS,
  HINT_COMMANDS,
  ITEMS,
  PAGE_COMMANDS,
  RECENT_IDS,
  RECENT_SEARCHES,
  SEMANTIC,
  type Item,
  type Kind
} from './fixtures'
import { KINDS, dayInMonth, fullDay, monthLabel, monthOf, monthSpan, search } from './model'
import { Avatar, Mark, Preview } from './Preview'

const ICON = { mail: MailIcon, teams: MessageSquare, matter: Briefcase, file: FileText } as const
const OPEN_LABEL: Record<Kind, string> = {
  mail: '打开邮件',
  teams: '打开对话',
  matter: '打开事项',
  file: '打开文件',
  person: '打开联系人'
}
type View = 'all' | Kind | 'similar' | 'ai'
/** 行的身份 = 所在分段 + 对象，同一对象可以同时在最佳匹配和时间线里。 */
interface Row {
  key: string
  item: Item
  date?: string
  /** 已在最佳匹配里出现过，时间线里变淡，只为占住日期位置。 */
  repeat?: boolean
}

export interface SurfaceProps {
  seed: string
  seedAi?: boolean
  compact: boolean
  onOpen(label: string): void
  onClose?(): void
  onPin?(): void
}

function excerpt(text: string, terms: readonly string[]): string {
  const at = terms.length ? text.toLowerCase().indexOf(terms[0]!.toLowerCase()) : 0
  return at > 10 ? `…${text.slice(at - 6)}` : text
}

function ResultRow({
  row,
  terms,
  selected,
  onSelect,
  onOpen
}: {
  row: Row
  terms: readonly string[]
  selected: boolean
  onSelect(): void
  onOpen(label: string): void
}): React.ReactElement {
  const { item } = row
  const [open, setOpen] = React.useState(false)
  const thread = item.mail?.thread
  const Icon = item.kind === 'person' ? null : ICON[item.kind]
  const hit = (x?: string): boolean =>
    !!x && terms.length > 0 && terms.every((t) => x.toLowerCase().includes(t.toLowerCase()))
  // 聊天没有标题，消息本身就是主文字，群名放在后面。
  const chat = item.kind === 'teams'
  const main = chat ? item.text : item.title
  const file = item.mail?.fileText
  const side = chat
    ? item.title === item.who
      ? ''
      : item.title
    : terms.length === 0 || hit(item.title)
      ? ''
      : hit(file) && !hit(item.text)
        ? file!
        : item.text
  return (
    <div>
      <div
        role="option"
        aria-selected={selected}
        className="sx-row"
        onClick={() => (selected ? onOpen(item.title) : onSelect())}
      >
        {Icon ? (
          <Icon size={15} strokeWidth={1.7} aria-label={KINDS.find(([k]) => k === item.kind)![1]} />
        ) : (
          <Avatar name={item.title} />
        )}
        <span
          className={`truncate ${hit(item.who) && item.kind !== 'person' ? 'text-ink-fg' : ''}`}
        >
          {item.kind === 'person' ? '联系人' : item.who}
        </span>
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={`truncate ${row.repeat ? 'text-[14px]' : 't'} ${side ? 'max-w-[66%] shrink-0' : ''}`}
          >
            <Mark text={main} terms={terms} soft />
          </span>
          {thread && thread.length > 1 && (
            <button
              type="button"
              tabIndex={-1}
              aria-expanded={open}
              aria-label={`展开会话，共 ${thread.length} 封`}
              onClick={(e) => {
                e.stopPropagation()
                setOpen(!open)
              }}
              className="inline-flex shrink-0 items-center rounded px-1 text-micro tabular-nums hover:bg-ink-fg/[0.1]"
            >
              {thread.length}
              <ChevronRight
                size={11}
                strokeWidth={2.2}
                className={`transition-transform duration-fast ${open ? 'rotate-90' : ''}`}
                aria-hidden
              />
            </button>
          )}
          {side && !row.repeat && (
            <span className="min-w-0 truncate">
              <Mark text={excerpt(side, terms)} terms={terms} soft />
            </span>
          )}
        </span>
        <span className="d">{row.date}</span>
      </div>
      {thread && thread.length > 1 && (
        <div className="sx-fold" data-open={open}>
          <div inert={!open}>
            {thread.map((x, i) => (
              <button
                key={i}
                type="button"
                tabIndex={-1}
                onClick={() => onOpen(item.title)}
                className="sx-row !h-8"
              >
                <span />
                <span className="truncate">{x.sender}</span>
                <span className="truncate text-ink-fg-1">
                  <Mark text={x.line} terms={terms} soft />
                </span>
                <span className="d">{fullDay(x.date)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function SearchSurface({
  seed,
  seedAi,
  compact,
  onOpen,
  onClose,
  onPin
}: SurfaceProps): React.ReactElement {
  const [query, setQueryRaw] = React.useState(seed)
  const [view, setView] = React.useState<View>(seedAi ? 'ai' : 'all')
  const [ai, setAi] = React.useState<'idle' | 'running' | 'done'>(seedAi ? 'done' : 'idle')
  const [picked, setPicked] = React.useState<string | null>(null)
  const [showWeak, setShowWeak] = React.useState(false)
  const [now, setNow] = React.useState<string | null>(null)
  const [landed, setLanded] = React.useState<{ m: string; n: number } | null>(null)
  const input = React.useRef<HTMLInputElement>(null)
  const list = React.useRef<HTMLDivElement>(null)
  const timer = React.useRef(0)

  const setQuery = (q: string): void => {
    window.clearTimeout(timer.current)
    setQueryRaw(q)
    setPicked(null)
    setAi('idle')
    setShowWeak(false)
    setNow(null)
    setLanded(null)
    setView((v) => (v === 'ai' || v === 'similar' ? 'all' : v))
    list.current?.scrollTo(0, 0)
  }
  const switchView = (v: View): void => {
    setView(v)
    setPicked(null)
    list.current?.scrollTo(0, 0)
  }

  // 中文输入法下按 / 键可能打出「、」或「／」，都算命令。
  const commandMode = /^[/／、]/.test(query)
  const empty = query.trim() === ''
  const res = React.useMemo(() => search(commandMode ? '' : query), [query, commandMode])
  const count = (k: Kind): number =>
    k === 'person' ? res.people.length : res.timeline.filter((x) => x.kind === k).length
  const total = res.timeline.length + res.people.length
  const exact = total + res.weak.length > 0

  // ── 当前视图的分段 ──────────────────────────────
  const sections: Array<{
    id: string
    title?: string
    count?: number
    month?: string
    rows: Row[]
  }> = []
  if (empty) {
    sections.push({
      id: 'recent',
      title: '最近打开',
      rows: RECENT_IDS.map((id) => {
        const item = ITEMS.find((x) => x.id === id)!
        return { key: `r:${id}`, item, date: item.date && fullDay(item.date) }
      })
    })
  } else if (view === 'ai') {
    if (ai === 'done')
      sections.push({
        id: 'cited',
        title: '依据',
        rows: SEMANTIC.slice(0, 2).map((item) => ({
          key: `a:${item.id}`,
          item,
          date: fullDay(item.date!)
        }))
      })
  } else if (!exact || view === 'similar') {
    if (res.similar.length)
      sections.push({
        id: 'similar',
        title: exact ? '没有出现搜索词，但内容相关' : '没有包含这些词的内容，以下意思相近',
        rows: res.similar.map((item) => ({ key: `s:${item.id}`, item, date: fullDay(item.date!) }))
      })
  } else {
    if (view === 'all' && res.best.length)
      sections.push({
        id: 'best',
        title: '最佳匹配',
        rows: res.best.map((item) => ({
          key: `b:${item.id}`,
          item,
          date: item.date && fullDay(item.date)
        }))
      })
    if (view === 'person')
      sections.push({
        id: 'people',
        rows: res.people.map((item) => ({ key: `p:${item.id}`, item }))
      })
    const line = (
      showWeak
        ? [...res.timeline, ...res.weak].sort((a, b) => b.date!.localeCompare(a.date!))
        : res.timeline
    ).filter((x) => view === 'all' || x.kind === view)
    for (const item of line) {
      const m = monthOf(item.date!)
      let s = sections.at(-1)
      if (s?.month !== m) sections.push((s = { id: m, title: monthLabel(m), month: m, rows: [] }))
      s!.rows.push({
        key: `t:${item.id}`,
        item,
        date: dayInMonth(item.date!),
        repeat: view === 'all' && res.best.includes(item)
      })
    }
  }
  const commands = query.slice(1).trim()
  const cmds = [
    ...PAGE_COMMANDS.map((c) => ['当前邮件', ...c] as const),
    ...GLOBAL_COMMANDS.map((c) => ['通用', ...c] as const)
  ].filter(([, n]) => n.includes(commandMode ? commands : query.trim()))
  // 普通搜索时，只有命令名以输入开头才带出一条，避免命令占位置。
  const inlineCmd =
    !commandMode && query.trim().length >= 2
      ? cmds.find(([, n]) => n.startsWith(query.trim()) || n === `前往${query.trim()}`)
      : undefined

  const similarSide =
    exact && !empty && !compact && view !== 'ai' && view !== 'similar'
      ? res.similar.slice(0, 3)
      : []
  const rows = commandMode ? [] : sections.flatMap((s) => s.rows)
  const keys = commandMode
    ? cmds.map(([, n]) => `c:${n}`)
    : [...(inlineCmd ? [`c:${inlineCmd[1]}`] : []), ...rows.map((r) => r.key)]
  const active =
    picked && (keys.includes(picked) || similarSide.some((x) => `s:${x.id}` === picked))
      ? picked
      : keys[0]
  const activeItem =
    rows.find((r) => r.key === active)?.item ?? similarSide.find((x) => `s:${x.id}` === active)
  const months =
    !empty && !commandMode && view !== 'ai'
      ? monthSpan(sections.filter((s) => s.month).flatMap((s) => s.rows.map((r) => r.item)))
      : []
  const perMonth = new Map(sections.filter((s) => s.month).map((s) => [s.month!, s.rows.length]))
  const peak = Math.max(1, ...perMonth.values())

  const runAi = (): void => {
    if (empty || commandMode) return
    setView('ai')
    setAi('running')
    setPicked(null)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setAi('done'), 2200)
  }
  React.useEffect(() => () => window.clearTimeout(timer.current), [])
  const views: Array<[View, string, number | null]> = [
    exact ? ['all', '全部', total] : ['all', '意思相近', res.similar.length],
    ...KINDS.map(([k, n]): [View, string, number] => [k, n, count(k)]).filter(
      ([k, , n]) => n > 0 || k === view
    ),
    ...(exact && res.similar.length > 0
      ? [['similar', '意思相近', res.similar.length] as [View, string, number]]
      : []),
    ...(ai !== 'idle' ? [['ai', 'AI 回答', null] as [View, string, null]] : [])
  ]
  const showTabs = !empty && !commandMode && (exact || ai !== 'idle')

  const openActive = (): void => {
    if (active?.startsWith('c:')) onOpen(`执行：${active.slice(2)}`)
    else if (activeItem) onOpen(activeItem.title)
  }
  const onKey = (e: React.KeyboardEvent): void => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      runAi()
      return
    }
    if (e.key === 'Enter' && e.target === input.current) {
      e.preventDefault()
      openActive()
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const i = keys.indexOf(active ?? '')
      setPicked(
        keys[Math.max(0, Math.min(keys.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))] ?? null
      )
      return
    }
    if (e.key === 'Tab' && showTabs) {
      e.preventDefault()
      const i = views.findIndex(([v]) => v === view)
      switchView(views[(i + (e.shiftKey ? -1 : 1) + views.length) % views.length]![0])
      return
    }
    if (e.key === 'Escape') {
      if (query) setQuery('')
      else onClose?.()
    }
  }
  React.useLayoutEffect(() => {
    if (!picked) return
    const el = list.current?.querySelector<HTMLElement>('[aria-selected=true]')
    if (el) el.scrollIntoView({ block: 'nearest' })
  }, [picked])

  // 类型切换的底色：量当前项的位置
  const tabs = React.useRef<HTMLDivElement>(null)
  const [pill, setPill] = React.useState<{ x: number; w: number } | null>(null)
  React.useLayoutEffect(() => {
    const el = tabs.current?.querySelector<HTMLElement>('[aria-selected=true]')
    setPill(el ? { x: el.offsetLeft, w: el.offsetWidth } : null)
  }, [view, showTabs, total, ai])

  const onScroll = (): void => {
    // 末尾几个月滚不到顶部，跳转引起的滚动以点的月份为准。
    if (jumped.current) {
      jumped.current = false
      return
    }
    const box = list.current!
    const top = box.getBoundingClientRect().top + 36
    const heads = [...box.querySelectorAll<HTMLElement>('section[data-month]')].filter(
      (s) => s.getBoundingClientRect().top <= top
    )
    setNow(heads.at(-1)?.dataset.month ?? null)
  }
  const jumped = React.useRef(false)
  const jump = (m: string): void => {
    const el = list.current?.querySelector<HTMLElement>(`section[data-month="${m}"]`)
    if (!el) return
    const before = list.current!.scrollTop
    list.current!.scrollTo(0, el.offsetTop - list.current!.offsetTop)
    jumped.current = list.current!.scrollTop !== before
    setNow(m)
    setLanded((x) => ({ m, n: (x?.n ?? 0) + 1 }))
    const first = sections.find((s) => s.month === m)?.rows[0]
    if (first) setPicked(first.key)
    input.current?.focus()
  }

  const commandRow = (name: string, key: string, note?: string): React.ReactElement => (
    <div
      key={name}
      role="option"
      aria-selected={active === `c:${name}`}
      className="sx-row !grid-cols-[minmax(0,1fr)_auto]"
      onClick={() => onOpen(`执行：${name}`)}
    >
      <span className="truncate">
        <span className="t">{name}</span>
        {note && <span className="ml-3">{note}</span>}
      </span>
      {key && <kbd className="sx-key">{key}</kbd>}
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col" onKeyDown={onKey}>
      <div className="flex h-14 shrink-0 items-center gap-3 px-5">
        <Search size={18} strokeWidth={1.8} className="shrink-0 text-ink-fg-2" aria-hidden />
        <input
          ref={input}
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          spellCheck={false}
          role="combobox"
          aria-expanded
          aria-controls="sx-list"
          aria-label="搜索"
          placeholder="搜索邮件、对话、事项、文件和人，输入 / 使用命令"
          className="min-w-0 flex-1 bg-transparent text-[17px] leading-6 text-ink-fg outline-none placeholder:text-ink-fg-2"
        />
        {res.conditions.map((c) => (
          <button
            key={c.raw}
            type="button"
            aria-label={`移除条件：${c.label}`}
            onClick={() => {
              setQuery(query.replace(c.raw, ' ').trim())
              input.current?.focus()
            }}
            className="group inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-ink-fg/[0.08] px-2 text-meta text-ink-fg-1 hover:text-ink-fg"
          >
            {c.label}
            <X
              size={12}
              strokeWidth={2}
              className="text-ink-fg-2 group-hover:text-ink-fg"
              aria-hidden
            />
          </button>
        ))}
        {onPin && !empty && !commandMode && (
          <button
            type="button"
            onClick={onPin}
            aria-label="在标签页中打开"
            title="在标签页中打开"
            className="grid h-7 w-7 place-items-center rounded-md text-ink-fg-2 hover:bg-ink-fg/[0.08] hover:text-ink-fg"
          >
            <AppWindow size={15} strokeWidth={1.7} />
          </button>
        )}
      </div>

      {empty && (
        <div className="flex shrink-0 items-center gap-1 overflow-hidden px-2 pb-2">
          {RECENT_SEARCHES.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => {
                setQuery(q)
                input.current?.focus()
              }}
              className="h-7 truncate rounded-md px-2.5 text-aux text-ink-fg-2 hover:bg-ink-fg/[0.07] hover:text-ink-fg"
            >
              {q}
            </button>
          ))}
        </div>
      )}
      {showTabs && (
        <div className="shrink-0 px-2 pb-2">
          <div ref={tabs} role="tablist" className="sx-tabs">
            {pill && (
              <span
                className="sx-tab-bg"
                style={{ width: pill.w, transform: `translateX(${pill.x}px)` }}
              />
            )}
            {views.map(([v, n, c]) => (
              <button
                key={v}
                type="button"
                role="tab"
                tabIndex={-1}
                aria-selected={view === v}
                onClick={() => {
                  switchView(v)
                  input.current?.focus()
                }}
                className="sx-tab"
              >
                {n}
                {c !== null && <span className="sx-tab-n">{c}</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1 border-t border-ink-border-soft">
        <div className="flex min-w-0 flex-1">
          <div
            ref={list}
            id="sx-list"
            role="listbox"
            aria-label="搜索结果"
            onScroll={onScroll}
            className="min-w-0 flex-1 overflow-y-auto px-2 pb-6 scrollbar-none"
          >
            {commandMode ? (
              <div className="pt-2">
                {(['当前邮件', '通用'] as const).map((g) => {
                  const own = cmds.filter(([x]) => x === g)
                  return own.length > 0 ? (
                    <section key={g} aria-label={g}>
                      <h2 className="flex h-8 items-end px-3 pb-1.5 text-meta text-ink-fg-2">
                        {g}
                      </h2>
                      {own.map(([, n, k]) => commandRow(n, k))}
                    </section>
                  ) : null
                })}
                {cmds.length === 0 && (
                  <p className="px-3 py-3 text-body text-ink-fg-2">没有这个命令</p>
                )}
              </div>
            ) : (
              <>
                {inlineCmd && view === 'all' && (
                  <div className="pt-2">{commandRow(inlineCmd[1], inlineCmd[2], '命令')}</div>
                )}
                {view === 'ai' && (
                  <div className="px-3 pb-2 pt-4 text-body leading-[23px]" aria-live="polite">
                    {ai === 'running' ? (
                      <span className="sx-think">正在读 12 封相关邮件</span>
                    ) : (
                      <>
                        <p className="sx-answer text-ink-fg">上周有两个人提到价格调整。</p>
                        <p className="sx-answer mt-1 text-ink-fg-1">
                          宋明远通知出厂价下周一生效，旧订单按下单日期执行。
                        </p>
                        <p className="sx-answer mt-1 text-ink-fg-1">
                          林越在讨论服务年费，300 和 360 两档还没定。
                        </p>
                      </>
                    )}
                  </div>
                )}
                {!exact && !empty && view !== 'ai' && (
                  <button
                    type="button"
                    onClick={runAi}
                    className="mt-2 flex h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-body text-ink-fg hover:bg-ink-fg/[0.05]"
                  >
                    <Sparkles size={15} strokeWidth={1.8} className="text-coral" aria-hidden />让 AI
                    读邮件回答这个问题<kbd className="sx-key ml-auto">⌘↩</kbd>
                  </button>
                )}
                {sections.map((s) => (
                  <section key={s.id} data-month={s.month} aria-label={s.title}>
                    {s.title && (
                      <h2 className="sticky top-0 z-10 flex h-9 items-end bg-[var(--sx-bg)] px-3 pb-1.5 text-meta text-ink-fg-2">
                        <span
                          key={landed?.m === s.month ? landed?.n : 0}
                          className={landed && landed.m === s.month ? 'sx-landed' : ''}
                        >
                          {s.title}
                        </span>
                      </h2>
                    )}
                    {!s.title && <div className="h-2" />}
                    {s.rows.map((r) => (
                      <ResultRow
                        key={r.key}
                        row={r}
                        terms={res.terms}
                        selected={active === r.key}
                        onSelect={() => {
                          setPicked(r.key)
                          input.current?.focus()
                        }}
                        onOpen={onOpen}
                      />
                    ))}
                  </section>
                ))}
                {empty && (
                  <section aria-label="命令">
                    <h2 className="flex h-9 items-end px-3 pb-1.5 text-meta text-ink-fg-2">命令</h2>
                    <p className="px-3 pb-2 pt-1 text-aux text-ink-fg-1">
                      输入 <kbd className="sx-key mx-0.5">/</kbd>{' '}
                      查看全部命令，后面接几个字可以筛选，例如：
                    </p>
                    <div className="flex flex-wrap gap-1.5 px-3">
                      {HINT_COMMANDS.map((n) => (
                        <button
                          key={n}
                          type="button"
                          tabIndex={-1}
                          onClick={() => {
                            setQuery(`/${n}`)
                            input.current?.focus()
                          }}
                          className="sx-hint"
                        >
                          <span className="text-ink-fg-2">/</span>
                          {n}
                        </button>
                      ))}
                    </div>
                  </section>
                )}
                {exact && !empty && view === 'all' && res.weak.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowWeak(!showWeak)}
                    className="mt-3 h-9 w-full rounded-lg px-3 text-left text-meta text-ink-fg-2 hover:bg-ink-fg/[0.05] hover:text-ink-fg"
                  >
                    {showWeak
                      ? '隐藏只在附件内容里提到的邮件'
                      : `另有 ${res.weak.length} 封只在附件内容里提到，显示`}
                  </button>
                )}
                {!empty && !exact && res.similar.length === 0 && view !== 'ai' && (
                  <p className="px-3 py-3 text-body text-ink-fg-2">没有找到，换个说法试试</p>
                )}
              </>
            )}
          </div>
          {months.length > 1 && (
            <nav className="sx-rail" aria-label="按月份跳转">
              {months.map((m, i) => {
                const n = perMonth.get(m) ?? 0
                return (
                  <button
                    key={m}
                    type="button"
                    tabIndex={-1}
                    disabled={n === 0}
                    className="sx-month"
                    data-now={(now ?? months.find((x) => perMonth.has(x))) === m}
                    title={`${monthLabel(m)}，${n} 条`}
                    aria-label={`跳到${monthLabel(m)}，${n} 条`}
                    onClick={() => jump(m)}
                  >
                    <i style={{ width: n ? 4 + (n / peak) * 18 : 0 }} />
                    <span>
                      {i > 0 && m.endsWith('-12') ? `’${m.slice(2, 4)}` : Number(m.slice(5))}
                    </span>
                  </button>
                )
              })}
            </nav>
          )}
        </div>

        {!compact && !commandMode && (
          <aside className="flex w-[38%] min-w-[340px] max-w-[440px] shrink-0 flex-col border-l border-ink-border-soft">
            {activeItem ? (
              <Preview key={activeItem.id} item={activeItem} terms={res.terms} onOpen={onOpen} />
            ) : (
              <div className="flex-1" />
            )}
            {similarSide.length > 0 && (
              <section
                aria-label="意思相近"
                className="sx-late shrink-0 border-t border-ink-border-soft px-3 pb-3 pt-3"
              >
                <h2 className="px-3 pb-1 text-meta text-ink-fg-2">意思相近</h2>
                {similarSide.map((x) => (
                  <div
                    key={x.id}
                    role="option"
                    aria-selected={active === `s:${x.id}`}
                    onClick={() =>
                      active === `s:${x.id}` ? onOpen(x.title) : setPicked(`s:${x.id}`)
                    }
                    className="sx-row !h-8 !grid-cols-[52px_minmax(0,1fr)_auto]"
                  >
                    <span className="truncate">{x.who}</span>
                    <span className="truncate text-ink-fg-1">{x.title}</span>
                    <span className="d">{fullDay(x.date!)}</span>
                  </div>
                ))}
              </section>
            )}
          </aside>
        )}
      </div>

      <footer className="flex h-10 shrink-0 items-center gap-5 border-t border-ink-border-soft px-5 text-meta text-ink-fg-2">
        {active && (
          <span>
            <kbd className="sx-key mr-1.5">↩</kbd>
            {activeItem ? OPEN_LABEL[activeItem.kind] : '执行'}
          </span>
        )}
        {showTabs && !compact && (
          <span>
            <kbd className="sx-key mr-1.5">⇥</kbd>切换类型
          </span>
        )}
        <span className="ml-auto flex gap-5">
          {!empty && !commandMode && ai === 'idle' && (
            <button type="button" onClick={runAi} className="hover:text-ink-fg">
              问 AI<kbd className="sx-key ml-1.5">⌘↩</kbd>
            </button>
          )}
          {empty && (
            <button
              type="button"
              onClick={() => {
                setQuery('/')
                input.current?.focus()
              }}
              className="hover:text-ink-fg"
            >
              命令<kbd className="sx-key ml-1.5">/</kbd>
            </button>
          )}
        </span>
      </footer>
    </div>
  )
}
