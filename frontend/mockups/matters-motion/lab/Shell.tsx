// 实验台外壳：场景导航 · 顶栏开关 · 舞台 · 调参面板。
// 外壳是安静的工具界面：ink-1 底、12/11 px 字、发丝线分隔；舞台用产品底色，内容按真实尺寸摆放。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PanelRightClose, PanelRightOpen, RotateCcw } from 'lucide-react'

import { useReducedMotion as useSystemReducedMotion } from '@shared/hooks/useReducedMotion'
import { cn } from '@shared/lib/cn'

import { Segmented, ToolButton } from './controls'
import { TuningPanel } from './Panel'
import { LabStageRoot, ReplayRegistryContext } from './runtime'
import { SCENES, type SceneEntry, defaultScene, findScene } from './scenes'
import { ACCENTS, type LabSpeed, type ReducedMode, SPEEDS, useLabStore } from './store'
import { applyTheme, useAccentSwatches } from './theme'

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

function TopBar({ onReplay }: { onReplay(): void }): React.JSX.Element {
  const ui = useLabStore((s) => s.ui)
  const setUi = useLabStore((s) => s.setUi)
  const swatches = useAccentSwatches(ui.theme)
  const system = useSystemReducedMotion()

  return (
    <header className="lab-topbar">
      <div className="flex min-w-0 items-center gap-2">
        <span className="lab-brand-dot" aria-hidden />
        <span className="truncate text-meta font-semibold text-ink-fg">事项动效实验台</span>
      </div>
      <div className="flex flex-1 items-center justify-end gap-4">
        <Segmented
          label="主题"
          value={ui.theme}
          options={[
            { value: 'dark', label: '深色' },
            { value: 'light', label: '浅色' }
          ]}
          onChange={(theme) => setUi({ theme })}
        />
        <div className="flex items-center gap-1.5">
          <span className="text-micro text-ink-fg-3">强调色</span>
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
        <Segmented<ReducedMode>
          label="减少动效"
          value={ui.reducedMode}
          options={[
            {
              value: 'system',
              label: '跟随系统',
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
          <ToolButton onClick={onReplay} title="重播当前场景">
            <RotateCcw size={13} />
            重播
          </ToolButton>
          <ToolButton
            onClick={() => setUi({ panelOpen: !ui.panelOpen })}
            active={ui.panelOpen}
            title={ui.panelOpen ? '收起调参面板' : '打开调参面板'}
          >
            {ui.panelOpen ? <PanelRightClose size={13} /> : <PanelRightOpen size={13} />}
            调参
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
  useEffect(() => {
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
            <Scene key={`${scene.meta.id}:${replayNonce}`} />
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

  return (
    <ReplayRegistryContext.Provider value={registry}>
      <div className={cn('lab-shell', ui.panelOpen && 'lab-shell-panel')}>
        <TopBar onReplay={replay} />
        <SceneNav current={sceneId} />
        <SceneStage scene={scene} replayNonce={replayNonce} />
        {ui.panelOpen ? <TuningPanel sceneId={sceneId} /> : null}
      </div>
    </ReplayRegistryContext.Provider>
  )
}
