import { useEffect, useState } from 'react'

import { SegmentedControl } from '@shared/components/ui/segmented'
import { Switch } from '@shared/components/ui/switch'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'

import { Foundations } from './Foundations'
import { ACCENTS, apply, initial, query, type Settings } from './look'
import { Scenes } from './Scenes'
import { ExistingStates } from './ExistingStates'
import { NewStates } from './NewStates'
import { Chapter } from './kit'

const CHAPTERS = [
  ['scenes', '合在一起看'],
  ['foundations', '颜色和字号'],
  ['states', '组件状态']
] as const

export function App(): React.ReactElement {
  const [settings, setSettings] = useState(initial)
  const change = (patch: Partial<Settings>): void => {
    const next = { ...settings, ...patch }
    history.replaceState(null, '', query(next) + location.hash)
    if (next.reduce !== settings.reduce) {
      location.reload()
      return
    }
    // 先换变量再渲染：并排对比的那一块在渲染时读取变量的取值。
    apply(next)
    setSettings(next)
  }
  useEffect(() => {
    document.title = `组件陈列 · ${settings.look === 'next' ? '新版' : '现在'}`
  }, [settings.look])

  return (
    <>
      <header className="g-bar">
        <div className="mx-auto flex max-w-[1240px] flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5 min-[641px]:px-8">
          <nav className="flex gap-4 text-aux text-ink-fg-1">
            {CHAPTERS.map(([id, label]) => (
              <a key={id} href={`#${id}`} className="hover:text-ink-fg">
                {label}
              </a>
            ))}
          </nav>
          <div className="flex flex-wrap min-[641px]:ml-auto items-center gap-x-5 gap-y-2">
            <div role="radiogroup" aria-label="强调色" className="flex items-center">
              {ACCENTS.map(([id, label]) => (
                <HoverTip key={id} asChild side="bottom" text={label}>
                  <button
                    type="button"
                    role="radio"
                    aria-label={label}
                    aria-checked={settings.accent === id}
                    onClick={() => change({ accent: id })}
                    className="grid size-6 place-items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
                  >
                    <AccentDot accent={id} settings={settings} on={settings.accent === id} />
                  </button>
                </HoverTip>
              ))}
            </div>
            <label className="flex items-center gap-2 text-aux text-ink-fg-1">
              减少动效
              <Switch checked={settings.reduce} onCheckedChange={(reduce) => change({ reduce })} />
            </label>
            <SegmentedControl
              ariaLabel="深浅"
              value={settings.theme}
              onChange={(theme) => change({ theme })}
              options={[
                { value: 'light', label: '浅色' },
                { value: 'dark', label: '深色' }
              ]}
            />
            <SegmentedControl
              ariaLabel="外观"
              value={settings.look}
              onChange={(look) => change({ look })}
              options={[
                { value: 'now', label: '现在' },
                { value: 'next', label: '新版' }
              ]}
            />
          </div>
        </div>
      </header>
      <main className="g-page">
        <Chapter id="scenes" title="合在一起看">
          <Scenes settings={settings} />
        </Chapter>
        <Chapter id="foundations" title="颜色、字号、圆角、层级">
          <Foundations settings={settings} />
        </Chapter>
        <Chapter id="states" title="组件状态">
          <NewStates />
          <ExistingStates settings={settings} />
        </Chapter>
      </main>
    </>
  )
}

function AccentDot({
  accent,
  settings,
  on
}: {
  accent: string
  settings: Settings
  on: boolean
}): React.ReactElement {
  const root = document.documentElement
  const before = root.dataset.accent
  root.dataset.accent = accent
  const color = getComputedStyle(root).getPropertyValue('--c-accent')
  root.dataset.accent = before
  return (
    <span
      key={settings.theme}
      style={{ background: `rgb(${color})` }}
      className={cn(
        'size-3 rounded-full',
        on && 'outline-2 outline-offset-2 outline-ink-fg-2 [outline-style:solid]'
      )}
    />
  )
}
