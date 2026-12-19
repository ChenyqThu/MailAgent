// 调参面板：按令牌分组的滑杆 + 数字输入；当前场景用到的组排在前面；导出为 TypeScript。

import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Copy, RotateCcw, X } from 'lucide-react'

import { cn } from '@shared/lib/cn'

import { buildExport, fmtNum } from './exportTs'
import { SCENE_KNOB_GROUPS } from './knobRegistry'
import { knobKey } from './knobs'
import { SCENES, type SceneEntry, findScene } from './scenes'
import { type PanelTab, useLabStore } from './store'
import {
  type CoreTokenName,
  CORE_TOKEN_NAMES,
  type ParamDef,
  TOKEN_DEF_BY_NAME,
  tokenParamKey
} from './tokens'

// ── 面板里一组参数的统一形状（核心令牌和场景旋钮共用） ─────────────────────

interface PanelParam extends ParamDef {
  storeKey: string
}

interface PanelGroup {
  id: string
  title: string
  subtitle: string
  meta?: string
  params: PanelParam[]
}

function tokenGroup(name: CoreTokenName): PanelGroup {
  const def = TOKEN_DEF_BY_NAME[name]
  return {
    id: `token:${name}`,
    title: name,
    subtitle: def.use,
    meta: def.source,
    params: def.params.map((p) => ({ ...p, storeKey: tokenParamKey(name, p.key) }))
  }
}

function sceneTitle(id: string): string {
  return findScene(id)?.meta.title ?? id
}

function knobGroups(sceneId: string): PanelGroup[] {
  return SCENE_KNOB_GROUPS.filter((g) => g.scene === sceneId).map((g, i) => ({
    id: `knobs:${g.scene}:${i}`,
    title: g.title ?? sceneTitle(g.scene),
    subtitle: g.subtitle ?? '场景旋钮',
    params: Object.entries(g.defs).map(([key, d]) => ({
      key,
      label: d.label,
      default: d.default,
      min: d.min,
      max: d.max,
      step: d.step,
      unit: d.unit ?? '',
      help: d.help,
      storeKey: knobKey(g.scene, key)
    }))
  }))
}

/** 「调参」入口用的组 id：令牌组是 token:<name> */
export function tokenGroupId(name: CoreTokenName): string {
  return `token:${name}`
}

// ── 数字输入：允许输入中间态，合法才提交 ─────────────────────────────────

function NumberField({
  value,
  param,
  onCommit
}: {
  value: number
  param: PanelParam
  onCommit(v: number): void
}): React.JSX.Element {
  const [text, setText] = useState(fmtNum(value))
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    if (!editing) setText(fmtNum(value))
  }, [value, editing])
  return (
    <input
      type="number"
      inputMode="decimal"
      aria-label={`${param.label}数值`}
      className="lab-num"
      value={text}
      min={param.min}
      max={param.max}
      step={param.step}
      onFocus={() => setEditing(true)}
      onBlur={() => {
        setEditing(false)
        setText(fmtNum(value))
      }}
      onChange={(e) => {
        setText(e.target.value)
        const n = Number(e.target.value)
        if (e.target.value.trim() !== '' && Number.isFinite(n)) onCommit(n)
      }}
    />
  )
}

function ParamRow({ param }: { param: PanelParam }): React.JSX.Element {
  const override = useLabStore((s) => s.values[param.storeKey])
  const setValue = useLabStore((s) => s.setValue)
  const resetKeys = useLabStore((s) => s.resetKeys)
  const value = override ?? param.default
  const modified = override !== undefined && override !== param.default
  const unit = param.unit === '×' ? '' : param.unit
  // 改回默认值时删掉覆写，「已改」标记和导出都以「是否有覆写」为准。
  const commit = (v: number): void => {
    if (v === param.default) resetKeys([param.storeKey])
    else setValue(param.storeKey, v)
  }
  return (
    <div className="lab-param">
      <div className="flex h-6 items-center gap-1.5">
        <span className="text-meta text-ink-fg-1">{param.label}</span>
        {modified ? (
          <span
            className="h-1.5 w-1.5 rounded-full bg-coral"
            title={`已改，默认 ${fmtNum(param.default)}`}
            aria-label="已改"
          />
        ) : null}
        <span className="flex-1" />
        {modified ? (
          <button
            type="button"
            className="lab-icon-btn"
            title={`重置为 ${fmtNum(param.default)}`}
            aria-label={`重置${param.label}`}
            onClick={() => resetKeys([param.storeKey])}
          >
            <RotateCcw size={11} />
          </button>
        ) : null}
        <NumberField value={value} param={param} onCommit={commit} />
        <span className="w-5 text-micro text-ink-fg-3">{unit}</span>
      </div>
      <input
        type="range"
        className="lab-range"
        aria-label={param.label}
        min={param.min}
        max={param.max}
        step={param.step}
        value={Math.min(param.max, Math.max(param.min, value))}
        onChange={(e) => commit(Number(e.target.value))}
      />
      <p className="text-micro text-ink-fg-3">
        {param.help}
        {modified ? <span className="text-ink-fg-3"> 默认 {fmtNum(param.default)}</span> : null}
      </p>
    </div>
  )
}

function GroupBlock({
  group,
  open,
  onToggle,
  flash,
  innerRef
}: {
  group: PanelGroup
  open: boolean
  onToggle(): void
  flash: boolean
  innerRef?: (el: HTMLElement | null) => void
}): React.JSX.Element {
  const values = useLabStore((s) => s.values)
  const resetKeys = useLabStore((s) => s.resetKeys)
  const changed = group.params.filter((p) => {
    const v = values[p.storeKey]
    return v !== undefined && v !== p.default
  }).length
  return (
    <section ref={innerRef} className={cn('lab-group', flash && 'lab-group-flash')}>
      <header className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left"
        >
          <ChevronRight
            size={12}
            className={cn(
              'shrink-0 text-ink-fg-3 transition-transform duration-fast',
              open && 'rotate-90'
            )}
          />
          <span className="font-mono text-meta font-medium text-ink-fg">{group.title}</span>
          <span className="truncate text-micro text-ink-fg-3">{group.subtitle}</span>
        </button>
        {changed ? (
          <>
            <span className="lab-badge" title="与默认不同的参数数">
              改 {changed}
            </span>
            <button
              type="button"
              className="lab-icon-btn"
              title="重置这一组"
              aria-label={`重置 ${group.title}`}
              onClick={() => resetKeys(group.params.map((p) => p.storeKey))}
            >
              <RotateCcw size={11} />
            </button>
          </>
        ) : null}
      </header>
      {open ? (
        <div className="pb-2 pl-[18px]">
          {group.meta ? (
            <p className="mb-1 text-micro text-ink-fg-3">现有对应：{group.meta}</p>
          ) : null}
          {group.params.map((p) => (
            <ParamRow key={p.storeKey} param={p} />
          ))}
        </div>
      ) : null}
    </section>
  )
}

// ── 参数页 ──────────────────────────────────────────────────────────────

function ParamsView({ scene }: { scene: SceneEntry | undefined }): React.JSX.Element {
  const sceneId = scene?.meta.id ?? ''
  const used = useMemo(() => new Set<CoreTokenName>(scene?.meta.tokens ?? []), [scene])
  const sections = useMemo(() => {
    const mine = knobGroups(sceneId)
    const usedTokens = CORE_TOKEN_NAMES.filter((n) => used.has(n)).map(tokenGroup)
    const rest = CORE_TOKEN_NAMES.filter((n) => !used.has(n)).map(tokenGroup)
    const otherKnobs = SCENES.filter((s) => s.meta.id !== sceneId).flatMap((s) =>
      knobGroups(s.meta.id)
    )
    return [
      { id: 'mine', label: '本场景旋钮', groups: mine, defaultOpen: true },
      { id: 'used', label: '本场景用到的令牌', groups: usedTokens, defaultOpen: true },
      {
        id: 'rest',
        label: usedTokens.length ? '其他令牌' : '核心令牌',
        groups: rest,
        defaultOpen: usedTokens.length === 0
      },
      { id: 'others', label: '其他场景的旋钮', groups: otherKnobs, defaultOpen: false }
    ].filter((s) => s.groups.length > 0)
  }, [sceneId, used])

  const [openMap, setOpenMap] = useState<Record<string, boolean>>({})
  const [flashId, setFlashId] = useState<string | null>(null)
  const groupEls = useRef(new Map<string, HTMLElement>())
  const focus = useLabStore((s) => s.focus)

  // 换场景：展开状态回到默认
  useEffect(() => setOpenMap({}), [sceneId])

  const isOpen = (groupId: string, defaultOpen: boolean): boolean => openMap[groupId] ?? defaultOpen

  // 「调参」入口：展开那一组、滚过去、闪一下
  useEffect(() => {
    if (!focus) return
    setOpenMap((m) => ({ ...m, [focus.group]: true }))
    setFlashId(focus.group)
    const raf = requestAnimationFrame(() => {
      groupEls.current.get(focus.group)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    })
    const t = window.setTimeout(() => setFlashId(null), 1200)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(t)
    }
  }, [focus])

  return (
    <div className="px-3 pb-6">
      {sections.map((sec) => (
        <div key={sec.id} className="pt-3">
          <h3 className="lab-section-title">{sec.label}</h3>
          {sec.groups.map((g) => (
            <GroupBlock
              key={g.id}
              group={g}
              open={isOpen(g.id, sec.defaultOpen)}
              onToggle={() => setOpenMap((m) => ({ ...m, [g.id]: !isOpen(g.id, sec.defaultOpen) }))}
              flash={flashId === g.id}
              innerRef={(el) => {
                if (el) groupEls.current.set(g.id, el)
                else groupEls.current.delete(g.id)
              }}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

// ── 导出页 ──────────────────────────────────────────────────────────────

function ExportView(): React.JSX.Element {
  const values = useLabStore((s) => s.values)
  const result = useMemo(() => buildExport(values, SCENE_KNOB_GROUPS, sceneTitle), [values])
  const areaRef = useRef<HTMLTextAreaElement | null>(null)
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => setStatus('idle'), [result.code])

  const selectAll = (): void => {
    areaRef.current?.focus()
    areaRef.current?.select()
  }

  const copy = (): void => {
    const text = result.code
    const fallback = (): void => {
      selectAll()
      setStatus('failed')
    }
    try {
      const p = navigator.clipboard?.writeText(text)
      if (!p) {
        fallback()
        return
      }
      p.then(() => setStatus('copied')).catch(fallback)
    } catch {
      fallback()
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 px-3 py-3">
      <div className="flex items-center gap-2">
        <button type="button" className="lab-btn lab-btn-primary" onClick={copy}>
          <Copy size={12} />
          复制为 TypeScript
        </button>
        <button type="button" className="lab-btn" onClick={selectAll}>
          全选
        </button>
        <span className="text-micro text-ink-fg-3" role="status">
          {status === 'copied'
            ? '已复制'
            : status === 'failed'
              ? '复制没成功，已全选，可手动复制'
              : ''}
        </span>
      </div>
      <div className="text-micro text-ink-fg-2">
        {result.changes.length ? (
          <>
            与默认不同 {result.changes.length} 处：
            {result.changes.map((c) => (
              <span key={c.key} className="ml-1 inline-block font-mono text-ink-fg-1">
                {c.label} {fmtNum(c.from)} → <span className="text-coral">{fmtNum(c.to)}</span>
              </span>
            ))}
          </>
        ) : (
          '全部是默认值。'
        )}
      </div>
      <textarea
        ref={areaRef}
        readOnly
        spellCheck={false}
        aria-label="导出的 TypeScript 代码"
        value={result.code}
        onFocus={(e) => e.currentTarget.select()}
        className="lab-code min-h-0 flex-1"
      />
    </div>
  )
}

// ── 面板外壳 ────────────────────────────────────────────────────────────

export function TuningPanel({
  sceneId,
  drawer = false,
  reduced = false,
  panelRef,
  onClose
}: {
  sceneId: string | undefined
  /** 窄窗口：浮在舞台右侧的抽屉，带关闭按钮 */
  drawer?: boolean
  /** 减少动效：抽屉出现时只淡入，不位移 */
  reduced?: boolean
  panelRef?: React.MutableRefObject<HTMLElement | null>
  onClose?: () => void
}): React.JSX.Element {
  const tab = useLabStore((s) => s.ui.panelTab)
  const setUi = useLabStore((s) => s.setUi)
  const changed = useLabStore((s) => Object.keys(s.values).length)
  const resetAll = useLabStore((s) => s.resetAll)
  const [confirming, setConfirming] = useState(false)
  const scene = findScene(sceneId)

  useEffect(() => {
    if (!confirming) return
    const t = window.setTimeout(() => setConfirming(false), 3000)
    return () => window.clearTimeout(t)
  }, [confirming])

  const tabs: Array<{ id: PanelTab; label: string }> = [
    { id: 'params', label: '参数' },
    { id: 'export', label: '导出' }
  ]

  return (
    <aside
      ref={panelRef as React.Ref<HTMLElement> | undefined}
      className={cn('lab-panel', drawer && 'lab-panel-drawer')}
      data-reduced={reduced ? 'true' : 'false'}
      aria-label="调参面板"
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-[var(--hairline-strong)] px-3">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setUi({ panelTab: t.id })}
            className={cn('lab-tab', tab === t.id && 'lab-tab-on')}
            aria-pressed={tab === t.id}
          >
            {t.label}
          </button>
        ))}
        <span className="flex-1" />
        {changed ? (
          <button
            type="button"
            className={cn('lab-btn', confirming && 'lab-btn-danger')}
            onClick={() => {
              if (confirming) {
                resetAll()
                setConfirming(false)
              } else setConfirming(true)
            }}
          >
            <RotateCcw size={11} />
            {confirming ? '确认全部重置' : '全部重置'}
          </button>
        ) : (
          <span className="text-micro text-ink-fg-3">全部是默认值</span>
        )}
        {drawer && onClose ? (
          <button
            type="button"
            className="lab-icon-btn ml-1"
            onClick={onClose}
            aria-label="收起调参面板"
            title="收起调参面板（Esc）"
          >
            <X size={13} />
          </button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'params' ? <ParamsView scene={scene} /> : <ExportView />}
      </div>
    </aside>
  )
}
