// 实验台外壳：场景导航 · 顶栏开关 · 舞台 · 调参面板。
// 外壳是安静的工具界面：ink-1 底、12/11 px 字、发丝线分隔；舞台用产品底色，内容按真实尺寸摆放。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, PanelRightClose, PanelRightOpen, RotateCcw } from 'lucide-react'

import { useReducedMotion as useSystemReducedMotion } from '@shared/hooks/useReducedMotion'
import { cn } from '@shared/lib/cn'

import { SharedMotionBridge } from '../parts/SharedMotionBridge'
import { Segmented, ToolButton } from './controls'
import { TuningPanel } from './Panel'
import { LabStageRoot, ReplayRegistryContext } from './runtime'
import { SCENES, type SceneEntry, defaultScene, findScene } from './scenes'
import { ACCENTS, type LabSpeed, type ReducedMode, SPEEDS, useLabStore } from './store'
import { applyTheme, useAccentSwatches } from './theme'
import {
  COMPACT_QUERY,
  DRAWER_QUERY,
  NAV_TOP_QUERY,
  hasUserActivation,
  useMediaQuery
} from './viewport'

function readHash(): string {
  return window.location.hash.replace(/^#/, '')
}

function useHash(): string {
  const [hash, setHash] = useState(readHash)
  useEffect(() => {
    const on = (): void => setHash(readHash())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return hash
}

function speedLabel(s: number): string {
  return `${s}×`
}

/** 窄窗口下的强调色：一个小按钮，点开弹层选色（弹层用 fixed 定位，不被顶栏的横向滚动裁掉）。 */
function AccentPopover({
  swatches
}: {
  swatches: Record<string, string | undefined>
}): React.JSX.Element {
  const accent = useLabStore((s) => s.ui.accent)
  const setUi = useLabStore((s) => s.setUi)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const btn = useRef<HTMLButtonElement | null>(null)
  const pop = useRef<HTMLDivElement | null>(null)
  const current = ACCENTS.find((a) => a.id === accent)
  const open = pos !== null

  const close = useCallback((refocus: boolean) => {
    setPos(null)
    if (refocus) btn.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent): void => {
      const t = e.target as Node
      if (pop.current?.contains(t) || btn.current?.contains(t)) return
      close(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      // preventDefault：让抽屉的 Esc 处理知道这一下已经被弹层用掉
      e.preventDefault()
      close(true)
    }
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, close])

  useEffect(() => {
    if (open) pop.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true })
  }, [open])

  return (
    <>
      <button
        ref={btn}
        type="button"
        className="lab-tool lab-accent-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`强调色：${current?.label ?? ''}`}
        title={`强调色：${current?.label ?? ''}`}
        onClick={() => {
          if (open) return close(false)
          const r = btn.current?.getBoundingClientRect()
          if (r) setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 200)) })
        }}
      >
        <span
          className="lab-swatch lab-swatch-static"
          style={{ background: swatches[accent] ? `rgb(${swatches[accent]})` : undefined }}
        />
        <ChevronDown size={11} aria-hidden />
      </button>
      {pos ? (
        <div
          ref={pop}
          role="radiogroup"
          aria-label="强调色"
          className="lab-pop"
          style={{ top: pos.top, left: pos.left }}
        >
          {ACCENTS.map((a) => (
            <button
              key={a.id}
              type="button"
              role="radio"
              aria-checked={accent === a.id}
              className={cn('lab-pop-item', accent === a.id && 'lab-pop-item-on')}
              onClick={() => {
                setUi({ accent: a.id })
                close(true)
              }}
            >
              <span
                className="lab-swatch lab-swatch-static"
                style={{ background: swatches[a.id] ? `rgb(${swatches[a.id]})` : undefined }}
              />
              {a.label}
            </button>
          ))}
        </div>
      ) : null}
    </>
  )
}

/** 窄窗口（< 960 px）下替代左侧导航的场景切换：原生 select，键盘可用，显示场景名和 #id。 */
function SceneSwitch({ current }: { current: string | undefined }): React.JSX.Element | null {
  if (SCENES.length === 0) return null
  return (
    <select
      className="lab-select"
      aria-label="场景"
      title="切换场景"
      data-lab-scene-select=""
      value={current ?? ''}
      onChange={(e) => {
        window.location.hash = e.target.value
      }}
      onKeyDown={(e) => {
        e.currentTarget.dataset.kbd = '1'
      }}
      onPointerDown={(e) => {
        delete e.currentTarget.dataset.kbd
      }}
      onBlur={(e) => {
        delete e.currentTarget.dataset.kbd
      }}
    >
      {SCENES.map((s) => (
        <option key={s.meta.id} value={s.meta.id}>
          {s.meta.title}  #{s.meta.id}
        </option>
      ))}
    </select>
  )
}

function TopBar({
  onReplay,
  navTop,
  current
}: {
  onReplay(): void
  navTop: boolean
  current: string | undefined
}): React.JSX.Element {
  const ui = useLabStore((s) => s.ui)
  const setUi = useLabStore((s) => s.setUi)
  const setPanel = useLabStore((s) => s.setPanel)
  const swatches = useAccentSwatches(ui.theme)
  const system = useSystemReducedMotion()
  const compact = useMediaQuery(COMPACT_QUERY)

  return (
    <header className="lab-topbar">
      <div className="flex min-w-0 shrink-0 items-center gap-2">
        <span className="lab-brand-dot" aria-hidden />
        <span className="lab-brand-text truncate text-meta font-semibold text-ink-fg">事项动效实验台</span>
      </div>
      {navTop ? <SceneSwitch current={current} /> : null}
      <div className="lab-topbar-right">
        <Segmented
          label="主题"
          value={ui.theme}
          options={[
            { value: 'dark', label: '深色' },
            { value: 'light', label: '浅色' }
          ]}
          onChange={(theme) => setUi({ theme })}
        />
        {compact ? (
          <AccentPopover swatches={swatches} />
        ) : (
          <div className="flex items-center gap-1.5">
            <span className="lab-seg-label text-micro text-ink-fg-3">强调色</span>
            <div role="radiogroup" aria-label="强调色" className="flex items-center gap-1">
              {ACCENTS.map((a) => {
                const rgb = swatches[a.id]
                return (
                  <button
                    key={a.id}
                    type="button"
                    role="radio"
                    aria-checked={ui.accent === a.id}
                    aria-label={a.label}
                    title={a.label}
                    onClick={() => setUi({ accent: a.id })}
                    className={cn('lab-swatch', ui.accent === a.id && 'lab-swatch-on')}
                    style={{ background: rgb ? `rgb(${rgb})` : undefined }}
                  />
                )
              })}
            </div>
          </div>
        )}
        <Segmented<ReducedMode>
          label="减少动效"
          value={ui.reducedMode}
          options={[
            {
              value: 'system',
              label: '跟随系统',
              short: '系统',
              title: `系统当前：${system ? '减少动效' : '正常动效'}`
            },
            { value: 'on', label: '开' },
            { value: 'off', label: '关' }
          ]}
          onChange={(reducedMode) => setUi({ reducedMode })}
        />
        <Segmented<LabSpeed>
          label="速度"
          value={ui.speed}
          options={SPEEDS.map((s) => ({ value: s, label: speedLabel(s) }))}
          onChange={(speed) => setUi({ speed })}
        />
        <div className="flex items-center gap-1">
          <ToolButton onClick={onReplay} title="重播当前场景" label="重播">
            <RotateCcw size={13} />
          </ToolButton>
          <ToolButton
            onClick={() => setPanel(!ui.panelOpen)}
            active={ui.panelOpen}
            title={ui.panelOpen ? '收起调参面板' : '打开调参面板'}
            label="调参"
          >
            {ui.panelOpen ? <PanelRightClose size={13} /> : <PanelRightOpen size={13} />}
          </ToolButton>
        </div>
      </div>
    </header>
  )
}

function SceneNav({ current }: { current: string | undefined }): React.JSX.Element {
  return (
    <nav className="lab-nav" aria-label="场景">
      <h2 className="lab-section-title px-3 pt-3">场景</h2>
      <ul className="px-1.5 pb-3">
        {SCENES.map((s) => (
          <li key={s.meta.id}>
            <a
              href={`#${s.meta.id}`}
              aria-current={s.meta.id === current ? 'page' : undefined}
              className={cn('lab-nav-item', s.meta.id === current && 'lab-nav-item-on')}
            >
              <span className="flex items-baseline gap-1.5">
                <span className="text-meta font-medium">{s.meta.title}</span>
                <span className="font-mono text-micro text-ink-fg-3">#{s.meta.id}</span>
              </span>
              <span className="line-clamp-2 text-micro text-ink-fg-3">{s.meta.summary}</span>
            </a>
          </li>
        ))}
        {SCENES.length === 0 ? (
          <li className="px-2 py-1 text-micro text-ink-fg-3">
            还没有场景。新建 scenes/&lt;id&gt;/index.tsx。
          </li>
        ) : null}
      </ul>
    </nav>
  )
}

function SceneStage({
  scene,
  replayNonce
}: {
  scene: SceneEntry | undefined
  replayNonce: number
}): React.JSX.Element {
  const stageEl = useRef<HTMLDivElement | null>(null)
  const id = scene?.meta.id

  // 切场景后把焦点放到舞台：托管页面在 iframe 里，只有获得焦点后才收得到键盘。
  // 没有用户激活时不能聚焦（iframe 的权限策略会报 focus-without-user-activation）：
  // 首次加载就是这种情况，用户点一下舞台后焦点自然落到舞台上。
  // 用键盘在顶栏场景下拉里切换时，焦点留在下拉上，否则方向键只能切一次。
  useEffect(() => {
    if (!hasUserActivation()) return
    const active = document.activeElement
    if (active instanceof HTMLElement && active.dataset.labSceneSelect !== undefined && active.dataset.kbd) return
    stageEl.current?.focus({ preventScroll: true })
  }, [id])

  const width = scene?.meta.stage?.width ?? 'fluid'
  const align = scene?.meta.stage?.align ?? 'top'
  const surface = scene?.meta.stage?.surface ?? 'app'
  const Scene = scene?.Component

  return (
    <LabStageRoot
      className={cn('lab-stage', surface === 'app' && 'lab-stage-app')}
      onElement={(el) => {
        stageEl.current = el
      }}
    >
      {scene && Scene ? (
        <div className="lab-stage-inner">
          <div className="lab-stage-head" style={width === 'fluid' ? undefined : { width }}>
            <h1 className="text-meta font-medium text-ink-fg-2">{scene.meta.title}</h1>
            <p className="text-micro text-ink-fg-3">{scene.meta.summary}</p>
          </div>
          <div
            className={cn('lab-frame', align === 'center' && 'lab-frame-center')}
            style={width === 'fluid' ? undefined : { width, flex: 'none' }}
            data-lab-frame=""
          >
            {/* 场景里用到的产品共享组件（助手标记、步骤图标、步骤流）从这里拿实验台的动效环境 */}
            <SharedMotionBridge>
              <Scene key={`${scene.meta.id}:${replayNonce}`} />
            </SharedMotionBridge>
          </div>
        </div>
      ) : (
        <div className="grid h-full place-items-center text-meta text-ink-fg-3">没有找到场景</div>
      )}
    </LabStageRoot>
  )
}

export function LabShell(): React.JSX.Element {
  const ui = useLabStore((s) => s.ui)
  const setUi = useLabStore((s) => s.setUi)
  const hash = useHash()
  const scene = findScene(hash) ?? findScene(ui.scene) ?? defaultScene()
  const sceneId = scene?.meta.id

  useEffect(() => {
    applyTheme(ui.theme, ui.accent)
  }, [ui.theme, ui.accent])

  useEffect(() => {
    if (sceneId && sceneId !== ui.scene) setUi({ scene: sceneId })
  }, [sceneId, ui.scene, setUi])

  // 重播：场景注册了回调就调用回调，否则换 key 重挂。
  const callbacks = useRef(new Set<() => void>())
  const registry = useMemo(
    () => ({
      register(fn: () => void) {
        callbacks.current.add(fn)
        return () => {
          callbacks.current.delete(fn)
        }
      }
    }),
    []
  )
  const [replayNonce, setReplayNonce] = useState(0)
  const replay = useCallback(() => {
    if (callbacks.current.size > 0) for (const fn of callbacks.current) fn()
    else setReplayNonce((n) => n + 1)
  }, [])

  // 窄窗口：< 1280 px 调参面板改成浮在舞台右侧的抽屉；< 960 px 导航收进顶栏。
  const drawer = useMediaQuery(DRAWER_QUERY)
  const navTop = useMediaQuery(NAV_TOP_QUERY)
  const setPanel = useLabStore((s) => s.setPanel)
  const reducedMode = useLabStore((s) => s.ui.reducedMode)
  const systemReduced = useSystemReducedMotion()
  const reduced = reducedMode === 'on' ? true : reducedMode === 'off' ? false : systemReduced
  const drawerOpen = drawer && ui.panelOpen

  // 抽屉打开时按 Esc 关闭。舞台里的场景先收到按键：场景已处理（preventDefault）或
  // 弹层已用掉这一下时不再关抽屉；焦点在抽屉里或在页面外围时才关，并把焦点还给舞台。
  const panelEl = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (!drawerOpen) return
    const on = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
      const active = document.activeElement
      const inPanel = !!panelEl.current && !!active && panelEl.current.contains(active)
      setPanel(false)
      if (inPanel || active === document.body) {
        document.querySelector<HTMLElement>('[data-lab-stage]')?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [drawerOpen, setPanel])

  return (
    <ReplayRegistryContext.Provider value={registry}>
      <div
        className={cn(
          'lab-shell',
          ui.panelOpen && !drawer && 'lab-shell-panel',
          navTop && 'lab-shell-nav-top'
        )}
      >
        <TopBar onReplay={replay} navTop={navTop} current={sceneId} />
        {navTop ? null : <SceneNav current={sceneId} />}
        <SceneStage scene={scene} replayNonce={replayNonce} />
        {ui.panelOpen ? (
          <TuningPanel
            sceneId={sceneId}
            drawer={drawer}
            reduced={reduced}
            panelRef={panelEl}
            onClose={() => setPanel(false)}
          />
        ) : null}
      </div>
    </ReplayRegistryContext.Provider>
  )
}
