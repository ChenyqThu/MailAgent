import { Plus } from 'lucide-react'
import { animate, AnimatePresence, motion, useMotionValue, useReducedMotion } from 'motion/react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import { INBOX } from './matterData'
import { createWith, fileTasks, guess } from './matterStore'
import { find, useStore } from './store'

interface MoveUi {
  /** 在 anchor 旁边弹出「归到事项」 */
  pick: (ids: string[], anchor: Element, done?: () => void) => void
  /** 按住任务行时调用，移动超过几像素才算拖 */
  hold: (event: ReactPointerEvent, ids: string[], title: string, done?: () => void) => void
  dragging: string[]
  over: string | null
}

const Ui = createContext<MoveUi | null>(null)
export const useMoveUi = (): MoveUi => {
  const ui = useContext(Ui)
  if (!ui) throw new Error('MoveUi 要包在外面')
  return ui
}

/** 收进事项的任务会离开当前列表，把焦点交给相邻的一行 */
export function focusAfter(ids: string[]): () => void {
  const rows = [...document.querySelectorAll<HTMLElement>('[data-item]')]
  const at = rows.findIndex((r) => ids.includes(r.dataset.item ?? ''))
  const next = rows.slice(at).find((r) => !ids.includes(r.dataset.item ?? '')) ?? rows[at - 1]
  return () => next?.focus({ preventScroll: true })
}

interface Option {
  key: string
  name: string
  hint?: string
  run: () => void
}

const WIDTH = 280

function Picker({
  ids,
  anchor,
  close
}: {
  ids: string[]
  anchor: DOMRect
  close: (moved: boolean) => void
}): JSX.Element {
  const { matters } = useStore()
  const [query, setQuery] = useState('')
  const [naming, setNaming] = useState(false)
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const tip = useMemo(() => guess(ids), [ids])
  const [place, setPlace] = useState({ left: 0, top: 0 })

  const from = new Set(ids.map((id) => find(id)?.matter))
  const here = from.size === 1 ? [...from][0] : undefined
  const typed = query.trim()
  const move = (name: string) => (): void => {
    fileTasks(ids, name)
    close(true)
  }
  const create = (name: string) => (): void => {
    createWith(name, ids)
    close(true)
  }
  const startNaming = (): void => {
    const first = tip?.isNew ? tip.name : (find(ids[0])?.title ?? '')
    setNaming(true)
    setQuery(first)
    requestAnimationFrame(() => input.current?.select())
  }

  const names = [
    ...matters.filter((m) => !m.done && !m.archived).map((m) => m.name),
    ...(here === INBOX ? [] : [INBOX])
  ].filter((name) => name !== here && name !== (tip?.isNew ? undefined : tip?.name))
  const hit = (name: string): boolean => name.toLowerCase().includes(typed.toLowerCase())
  const options: Option[] = naming
    ? [{ key: 'new', name: typed ? `新建「${typed}」` : '写个名字', run: create(typed) }]
    : [
        ...(tip && hit(tip.name)
          ? [
              {
                key: 'tip',
                name: tip.isNew ? `新建「${tip.name}」` : tip.name,
                hint: 'Jarvis 推荐',
                run: tip.isNew ? create(tip.name) : move(tip.name)
              }
            ]
          : []),
        ...names.filter(hit).map((name) => ({ key: name, name, run: move(name) })),
        {
          key: 'new',
          name: typed ? `新建「${typed}」` : '新建事项',
          run: typed ? create(typed) : startNaming
        }
      ]
  const at = Math.min(active, options.length - 1)

  useLayoutEffect(() => {
    const height = box.current?.offsetHeight ?? 0
    const below = anchor.bottom + 6
    setPlace({
      left: Math.max(8, Math.min(anchor.right - WIDTH, innerWidth - WIDTH - 8)),
      top: below + height > innerHeight - 52 ? Math.max(8, anchor.top - height - 6) : below
    })
    // 只在打开时定位，搜索过程中变矮不跟着跳
  }, [anchor])
  useEffect(() => {
    input.current?.focus({ preventScroll: true })
    const out = (e: MouseEvent): void => {
      if (!box.current?.contains(e.target as Node)) close(false)
    }
    addEventListener('mousedown', out)
    return () => removeEventListener('mousedown', out)
  }, [close])
  useEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at])

  const onKey = (e: KeyboardEvent): void => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    e.stopPropagation()
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const by = e.key === 'ArrowDown' ? 1 : -1
      setActive((at + by + options.length) % options.length)
    } else if (e.key === 'Enter') {
      if (!naming || typed) options[at]?.run()
    } else if (e.key === 'Escape') {
      if (naming) {
        setNaming(false)
        setQuery('')
      } else if (query) setQuery('')
      else close(false)
    } else if (e.key === 'Tab') close(false)
    else return
    e.preventDefault()
  }

  return createPortal(
    <motion.div
      ref={box}
      className="menu m-pick"
      role="dialog"
      aria-label="归到事项"
      style={{ ...place, width: WIDTH }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.1 }}
      onKeyDown={onKey}
    >
      <input
        ref={input}
        role="combobox"
        aria-expanded
        aria-controls="m-pick-list"
        aria-activedescendant={`m-pick-${at}`}
        aria-label={naming ? '新事项的名字' : '搜索事项'}
        placeholder={naming ? '新事项的名字' : '归到哪个事项'}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setActive(0)
        }}
      />
      <div ref={list} id="m-pick-list" role="listbox" className="m-pick-list">
        {options.map((o, i) => (
          <button
            key={o.key}
            id={`m-pick-${i}`}
            role="option"
            aria-selected={i === at}
            data-active={i === at}
            tabIndex={-1}
            disabled={naming && !typed}
            onMouseMove={() => i !== at && setActive(i)}
            onClick={o.run}
          >
            {o.key === 'new' && <Plus size={14} />}
            <span className="cut grow">{o.name}</span>
            {o.hint && <span className="xs f3">{o.hint}</span>}
          </button>
        ))}
      </div>
    </motion.div>,
    document.body
  )
}

const dropAt = (x: number, y: number): HTMLElement | null =>
  document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop]') ?? null

export function MoveUiProvider({ children }: { children: ReactNode }): JSX.Element {
  const [picker, setPicker] = useState<{
    ids: string[]
    anchor: DOMRect
    from: Element
    done?: () => void
  } | null>(null)
  const [drag, setDrag] = useState<{ ids: string[]; title: string } | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const still = useReducedMotion()
  const x = useMotionValue(0)
  const y = useMotionValue(0)
  const scale = useMotionValue(1)
  const opacity = useMotionValue(1)

  const pick = useCallback<MoveUi['pick']>((ids, anchor, done) => {
    setPicker({ ids, anchor: anchor.getBoundingClientRect(), from: anchor, done })
  }, [])

  const hold = useCallback<MoveUi['hold']>(
    (event, ids, title, done) => {
      if (event.button !== 0) return
      const start = { x: event.clientX, y: event.clientY }
      let live = false
      let target: string | null = null

      const move = (e: PointerEvent): void => {
        if (!live) {
          if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 6) return
          live = true
          scale.set(1)
          opacity.set(1)
          setDrag({ ids, title })
          document.body.classList.add('m-dragging')
          getSelection()?.removeAllRanges()
        }
        x.set(e.clientX + 10)
        y.set(e.clientY + 6)
        const name = dropAt(e.clientX, e.clientY)?.dataset.drop ?? null
        const next = name && ids.some((id) => find(id)?.matter !== name) ? name : null
        if (next !== target) {
          target = next
          setOver(next)
        }
      }
      const finish = (): void => {
        removeEventListener('pointermove', move)
        removeEventListener('pointerup', up)
        removeEventListener('pointercancel', cancel)
        removeEventListener('keydown', key, true)
        document.body.classList.remove('m-dragging')
        setOver(null)
      }
      const flyTo = (to: { x: number; y: number }, small: boolean): void => {
        const timing = { duration: still ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] as const }
        void animate(x, to.x, timing)
        void animate(y, to.y, timing)
        void animate(scale, small ? 0.7 : 1, timing)
        void animate(opacity, 0, timing).then(() => setDrag(null))
      }
      const cancel = (): void => {
        finish()
        if (live) flyTo(start, false)
      }
      const up = (e: PointerEvent): void => {
        const row = target ? dropAt(e.clientX, e.clientY) : null
        if (!live) return finish()
        // 松手时浏览器还会补一次 click，别让它把这一行点开
        const eat = (c: MouseEvent): void => c.stopPropagation()
        addEventListener('click', eat, true)
        setTimeout(() => removeEventListener('click', eat, true), 0)
        if (!row || !target) return cancel()
        const box = row.getBoundingClientRect()
        const to = target
        finish()
        flyTo({ x: box.left + 16, y: box.top + 8 }, true)
        fileTasks(ids, to)
        done?.()
      }
      const key = (e: globalThis.KeyboardEvent): void => {
        if (e.key !== 'Escape' || !live) return
        e.stopPropagation()
        cancel()
      }
      addEventListener('pointermove', move)
      addEventListener('pointerup', up)
      addEventListener('pointercancel', cancel)
      addEventListener('keydown', key, true)
    },
    [opacity, scale, still, x, y]
  )

  const close = useCallback(
    (moved: boolean): void => {
      if (!picker) return
      const { from, done } = picker
      if (moved) done?.()
      else if (from instanceof HTMLElement) from.focus({ preventScroll: true })
      setPicker(null)
    },
    [picker]
  )
  const ui = useMemo<MoveUi>(
    () => ({ pick, hold, dragging: drag?.ids ?? [], over }),
    [pick, hold, drag, over]
  )

  return (
    <Ui.Provider value={ui}>
      {children}
      <AnimatePresence>
        {picker && <Picker key="pick" ids={picker.ids} anchor={picker.anchor} close={close} />}
      </AnimatePresence>
      {drag &&
        createPortal(
          <motion.div className="m-ghost s" style={{ x, y, scale, opacity }} aria-hidden>
            <span className="cut">{drag.title}</span>
            {drag.ids.length > 1 && <span className="m-ghost-n">{drag.ids.length}</span>}
          </motion.div>,
          document.body
        )}
    </Ui.Provider>
  )
}
