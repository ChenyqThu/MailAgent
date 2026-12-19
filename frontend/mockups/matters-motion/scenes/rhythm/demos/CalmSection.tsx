// 第三节：新内容不抢焦点。正在输入、正在看队列时，新卡、新步骤只更新计数，
// 出现一个「N 条新内容」的提示，点了才插入。输入框的焦点、光标位置、列表的滚动位置都不变。
// 右边是对照：同样的新内容，直接插进列表，正在看的那一行就被推走了。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, X } from 'lucide-react'

import { cn } from '@shared/lib/cn'

import { useKnobs, useLabMotion, useLabSequence } from '../../../lab'
import { ARRIVALS, BASE_ROWS, REPLY_DRAFT, WATCHING_INDEX, type QueueRow } from '../calm-data'
import { CountSwap, ProgressCount } from '../CountSwap'
import { Section, Well } from '../Section'
import { StaggerItem } from '../Stagger'
import { PressButton } from '../ui'
import { knobs } from '../tokens'

const DONE = 3
const LIST_H = 184

function makeArrival(n: number): QueueRow {
  const base = ARRIVALS[n % ARRIVALS.length]!
  return { ...base, id: `arr-${n}` }
}

interface Snap {
  focused: boolean
  caret: number
  scroll: number
  anchorTop: number
}

function Tag({ tag }: { tag: NonNullable<QueueRow['tag']> }): React.JSX.Element {
  return (
    <span className="mr-1.5 inline-flex h-[16px] items-center rounded-full bg-coral/15 px-1.5 align-[1px] text-micro font-medium text-coral">
      {tag}
    </span>
  )
}

function Rows({
  rows,
  newIds,
  watchingId
}: {
  rows: readonly QueueRow[]
  newIds: ReadonlySet<string>
  watchingId: string
}): React.JSX.Element {
  let fresh = 0
  return (
    <>
      {rows.map((r) => {
        const isNew = newIds.has(r.id)
        const idx = isNew ? fresh++ : 0
        return (
          <StaggerItem
            key={r.id}
            index={idx}
            enter={isNew}
            rise={6}
            data-row-id={r.id}
            className={cn(
              'flex h-9 items-center gap-2 px-3 text-meta text-ink-fg-1',
              r.id === watchingId && 'rh-watching'
            )}
          >
            <span className="min-w-0 flex-1 truncate">
              {r.tag ? <Tag tag={r.tag} /> : null}
              {r.text}
            </span>
            {r.id === watchingId ? (
              <span className="shrink-0 text-micro font-medium text-coral">正在看</span>
            ) : null}
          </StaggerItem>
        )
      })}
    </>
  )
}

/** 本方案：新内容只更新计数，点了「N 条新内容」才插入 */
function CalmPanel({
  arrived,
  registerTrigger
}: {
  arrived: readonly QueueRow[]
  registerTrigger: (prepare: () => void) => void
}): React.JSX.Element {
  const m = useLabMotion()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const [text, setText] = useState(REPLY_DRAFT)
  const [inserted, setInserted] = useState(0)
  const [now, setNow] = useState<Snap | null>(null)
  const baseline = useRef<Snap | null>(null)
  const watchingId = BASE_ROWS[WATCHING_INDEX]!.id

  const measure = useCallback((): Snap => {
    const input = inputRef.current
    const list = listRef.current
    const anchor = anchorRef.current?.querySelector<HTMLElement>(`[data-row-id="${watchingId}"]`)
    return {
      focused: !!input && document.activeElement === input,
      caret: input?.selectionStart ?? -1,
      scroll: Math.round(list?.scrollTop ?? 0),
      anchorTop:
        anchor && list
          ? Math.round(anchor.getBoundingClientRect().top - list.getBoundingClientRect().top)
          : -1
    }
  }, [watchingId])

  // 用户自己的操作（打字、点击、滚动）会更新「到来前」的基线；新内容到来只会让「现在」重新量一次
  const userActed = useCallback((): void => {
    baseline.current = measure()
    setNow(measure())
  }, [measure])

  // 初始：让「正在看」的那一行落在列表第二行的位置
  useLayoutEffect(() => {
    const list = listRef.current
    const row = anchorRef.current?.querySelector<HTMLElement>(`[data-row-id="${watchingId}"]`)
    if (list && row) list.scrollTop = row.offsetTop - 36
    baseline.current = measure()
  }, [measure, watchingId])

  // 每次渲染提交后重新量一次「现在」（不改基线；没变化就不更新，避免循环）
  useLayoutEffect(() => {
    const s = measure()
    setNow((prev) =>
      prev &&
      prev.focused === s.focused &&
      prev.caret === s.caret &&
      prev.scroll === s.scroll &&
      prev.anchorTop === s.anchorTop
        ? prev
        : s
    )
  })

  // 触发演示前：把光标放进输入框（不滚动页面），并把这一刻记为基线
  useEffect(() => {
    registerTrigger(() => {
      const input = inputRef.current
      if (input && document.activeElement !== input) {
        input.focus({ preventScroll: true })
      }
      baseline.current = measure()
      setNow(measure())
    })
  }, [registerTrigger, measure])

  const pending = arrived.length - inserted
  const rows: QueueRow[] = [...arrived.slice(0, inserted).reverse(), ...BASE_ROWS]
  const newIds = new Set(arrived.slice(0, inserted).map((a) => a.id))
  const remaining = BASE_ROWS.length + arrived.length - DONE

  const insertAll = (): void => {
    setInserted(arrived.length)
    const list = listRef.current
    if (list) {
      requestAnimationFrame(() =>
        list.scrollTo({ top: 0, behavior: m.reduced ? 'auto' : 'smooth' })
      )
    }
  }

  const cur: Snap = now ?? { focused: false, caret: 0, scroll: 0, anchorTop: 0 }
  const base = baseline.current ?? cur
  const same = {
    focus: cur.focused === base.focused,
    caret: cur.caret === base.caret,
    scroll: cur.scroll === base.scroll
  }

  return (
    <div className="flex min-w-0 flex-col" data-panel="calm">
      <PanelHead title="本方案" note="新内容只更新计数，点提示才插入" />

      <label className="mb-2 block">
        <span className="mb-1 block text-micro text-ink-fg-3">正在输入：回复苏蔓</span>
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyUp={userActed}
          onClick={userActed}
          onFocus={userActed}
          onBlur={userActed}
          onSelect={userActed}
          data-testid="calm-input"
          className="rh-focus h-8 w-full rounded-[var(--r-ctl)] border border-ink-border/70 bg-ink-3 px-2.5 text-meta text-ink-fg outline-none focus:border-coral/70 dark:border-ink-border/50 dark:bg-ink-2"
        />
      </label>

      <div className="mb-1 flex h-6 items-center justify-between">
        <ProgressCount done={DONE} remaining={remaining} className="text-micro text-ink-fg-2" />
        <div className="relative h-6 min-w-[100px]">
          <AnimatePresence>
            {pending > 0 ? (
              <motion.button
                key="pill"
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={insertAll}
                data-testid="calm-pill"
                initial={m.reduced ? { opacity: 0 } : { opacity: 0, scale: 0.9, y: -4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, transition: m.fade }}
                transition={m.reduced ? m.fade : m.spring('swap')}
                className="rh-focus absolute right-0 top-0 flex h-6 items-center gap-1 rounded-full bg-coral px-2.5 text-micro font-medium text-accent-fg shadow-[0_1px_3px_rgb(0_0_0/0.3)]"
              >
                <CountSwap value={pending} /> 条新内容
              </motion.button>
            ) : null}
          </AnimatePresence>
        </div>
      </div>

      <div
        ref={listRef}
        onScroll={userActed}
        data-testid="calm-list"
        className="relative overflow-y-auto overscroll-contain rounded-[var(--r-ctl)] bg-ink-3 dark:bg-ink-2"
        style={{ height: LIST_H }}
      >
        <div ref={anchorRef}>
          <Rows rows={rows} newIds={newIds} watchingId={watchingId} />
        </div>
      </div>

      <dl className="mt-2 space-y-1 text-micro" data-testid="calm-readout">
        <ReadoutHead />
        <Check3
          label="输入框焦点"
          before={base.focused ? '在' : '不在'}
          now={cur.focused ? '在' : '不在'}
          same={same.focus}
        />
        <Check3
          label="光标位置"
          before={String(base.caret)}
          now={String(cur.caret)}
          same={same.caret}
        />
        <Check3
          label="列表滚动"
          before={`${base.scroll} px`}
          now={`${cur.scroll} px`}
          same={same.scroll}
        />
        <Check3
          label="正在看那行"
          before={`距顶 ${base.anchorTop} px`}
          now={`${cur.anchorTop} px`}
          same={cur.anchorTop === base.anchorTop}
        />
      </dl>
    </div>
  )
}

function PanelHead({
  title,
  note,
  muted = false
}: {
  title: string
  note: string
  muted?: boolean
}): React.JSX.Element {
  return (
    <div className="mb-2 flex items-baseline gap-2">
      <h3 className={cn('text-meta font-medium', muted ? 'text-ink-fg-2' : 'text-ink-fg')}>
        {title}
      </h3>
      <span className="truncate text-micro text-ink-fg-3">{note}</span>
    </div>
  )
}

function ReadoutHead(): React.JSX.Element {
  return (
    <div className="flex items-center gap-2 text-ink-fg-3">
      <dt className="w-[68px] shrink-0" />
      <dd>新内容到来前 → 现在</dd>
    </div>
  )
}

function Check3({
  label,
  before,
  now,
  same
}: {
  label: string
  before: string
  now: string
  same: boolean
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-2" data-check={label} data-same={same ? 'true' : 'false'}>
      <dt className="w-[68px] shrink-0 text-ink-fg-3">{label}</dt>
      <dd className="flex min-w-0 flex-1 items-center gap-1.5 tabular-nums text-ink-fg-1">
        <span className="text-ink-fg-3">{before}</span>
        <span className="text-ink-fg-3">→</span>
        <span>{now}</span>
        {same ? (
          <span className="ml-auto flex items-center gap-0.5 text-ok">
            <Check size={11} /> 不变
          </span>
        ) : (
          <span className="ml-auto flex items-center gap-0.5 text-fail">
            <X size={11} /> 变了
          </span>
        )}
      </dd>
    </div>
  )
}

/** 对照：新内容直接插到最上面，浏览器的滚动锚定也关掉，正在看的行被推走 */
function NaivePanel({ arrived }: { arrived: readonly QueueRow[] }): React.JSX.Element {
  const listRef = useRef<HTMLDivElement | null>(null)
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const watchingId = BASE_ROWS[WATCHING_INDEX]!.id
  const [top, setTop] = useState(0)
  const first = useRef<number | null>(null)

  const readTop = useCallback((): number | null => {
    const list = listRef.current
    const row = anchorRef.current?.querySelector<HTMLElement>(`[data-row-id="${watchingId}"]`)
    return list && row
      ? Math.round(row.getBoundingClientRect().top - list.getBoundingClientRect().top)
      : null
  }, [watchingId])

  useLayoutEffect(() => {
    const list = listRef.current
    const row = anchorRef.current?.querySelector<HTMLElement>(`[data-row-id="${watchingId}"]`)
    if (list && row) list.scrollTop = row.offsetTop - 36
  }, [watchingId])

  useLayoutEffect(() => {
    const t = readTop()
    if (t === null) return
    if (first.current === null) first.current = t
    setTop(t)
  })

  const rows: QueueRow[] = [...[...arrived].reverse(), ...BASE_ROWS]
  const remaining = BASE_ROWS.length + arrived.length - DONE

  const moved = first.current !== null && top !== first.current

  return (
    <div className="flex min-w-0 flex-col" data-panel="naive">
      <PanelHead title="对照" note="新内容直接插到列表最上面" muted />
      <div className="mb-2 block">
        <span className="mb-1 block text-micro text-ink-fg-3">同样的列表，没有任何保护</span>
        <div className="flex h-8 items-center rounded-[var(--r-ctl)] border border-dashed border-ink-border/50 px-2.5 text-meta text-ink-fg-3">
          新卡、新步骤、新消息一到就进来
        </div>
      </div>
      <div className="mb-1 flex h-6 items-center">
        <ProgressCount done={DONE} remaining={remaining} className="text-micro text-ink-fg-2" />
      </div>
      <div
        ref={listRef}
        data-testid="naive-list"
        className="rh-noscroll-anchor relative overflow-y-auto overscroll-contain rounded-[var(--r-ctl)] bg-ink-3 dark:bg-ink-2"
        style={{ height: LIST_H }}
      >
        <div ref={anchorRef}>
          <Rows rows={rows} newIds={new Set()} watchingId={watchingId} />
        </div>
      </div>
      <dl className="mt-2 space-y-1 text-micro">
        <ReadoutHead />
        <Check3
          label="正在看那行"
          before={`距顶 ${first.current ?? 0} px`}
          now={`${top} px`}
          same={!moved}
        />
      </dl>
    </div>
  )
}

export function CalmSection(): React.JSX.Element {
  const { arrivalGap } = useKnobs(knobs)
  const seq = useLabSequence()
  const [arrived, setArrived] = useState<QueueRow[]>([])
  const [resetKey, setResetKey] = useState(0)
  const counter = useRef(0)
  const prepare = useRef<(() => void) | null>(null)
  const registerTrigger = useCallback((fn: () => void) => {
    prepare.current = fn
  }, [])

  const push = (): void => {
    const row = makeArrival(counter.current++)
    setArrived((a) => [...a, row])
  }
  const arrive = (count: number): void => {
    prepare.current?.()
    seq.run(async ({ wait }) => {
      for (let i = 0; i < count; i++) {
        if (i > 0) await wait(arrivalGap)
        push()
      }
    })
  }
  const reset = (): void => {
    seq.cancel()
    counter.current = 0
    setArrived([])
    setResetKey((k) => k + 1)
  }

  return (
    <Section
      id="calm"
      title="新内容不抢焦点"
      desc="正在输入、正在看队列时，新来的内容只更新计数，点了「N 条新内容」才插入。"
      actions={
        <>
          <PressButton keepFocus onClick={() => arrive(1)} data-act="arrive-1">
            来 1 条
          </PressButton>
          <PressButton keepFocus tone="cta" onClick={() => arrive(3)} data-act="arrive-3">
            陆续来 3 条
          </PressButton>
          <PressButton keepFocus tone="quiet" onClick={reset} data-act="calm-reset">
            重置
          </PressButton>
        </>
      }
    >
      <Well>
        <div key={resetKey} className="grid grid-cols-2 gap-6">
          <CalmPanel arrived={arrived} registerTrigger={registerTrigger} />
          <NaivePanel arrived={arrived} />
        </div>
        <p className="mt-3 text-micro text-ink-fg-3">
          点上面的按钮时，光标会先放进左边的输入框，按钮本身不抢焦点。右边是同样的新内容，直接插入的话，正在看的那一行就被推走了。
        </p>
      </Well>
    </Section>
  )
}
