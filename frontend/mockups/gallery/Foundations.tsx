// 现行的颜色、字号和圆角，直接读产品变量。

import type { CSSProperties, ReactNode } from 'react'

import { Button } from '@shared/components/ui/button'
import { StatusText } from '@shared/components/ui/StatusText'

import type { Settings } from './look'
import { contrast, hex, paint, readVar, type Rgb } from './tokens'

const PRIORITIES = [
  ['crit', '紧急'],
  ['urg', '较急'],
  ['impt', '重要'],
  ['norm', '一般'],
  ['low', '低']
] as const

const RADII = [
  ['--r-small', '勾选框'],
  ['--r-tag', '小标签'],
  ['--r-ctl', '按钮、行'],
  ['--r-card', '卡片、浮层']
] as const

const color = (name: string): Rgb => paint(`rgb(${readVar(name)})`)

interface Surfaces {
  shell: Rgb
  board: Rgb
  card: Rgb
  float: Rgb
}

export function Foundations({ settings }: { settings: Settings }): React.ReactElement {
  // settings 变了就重新读一遍；读取是同步的，不会闪。
  const surfaces: Surfaces = {
    shell: color('--ink-0'),
    board: color('--ink-1'),
    card: paint(`rgb(${readVar('--ink-1')})`, readVar('--surface-card')),
    float: color('--ink-2')
  }
  return (
    <div
      className="g-board grid gap-x-12 gap-y-8 p-6 min-[1000px]:grid-cols-2"
      key={`${settings.theme}-${settings.accent}`}
    >
      <Levels surfaces={surfaces} />
      <AccentAndCritical surfaces={surfaces} />
      <FontSizes />
      <div className="grid content-start gap-8">
        <Priorities board={surfaces.board} />
        <Radii />
      </div>
    </div>
  )
}

function Part({ title, children }: { title: string; children: ReactNode }): React.ReactElement {
  return (
    <section>
      <h4 className="mb-3 text-body font-medium text-ink-fg">{title}</h4>
      {children}
    </section>
  )
}

function Levels({ surfaces }: { surfaces: Surfaces }): React.ReactElement {
  const levels: Array<[string, Rgb, CSSProperties]> = [
    ['外壳', surfaces.shell, {}],
    ['内容板', surfaces.board, {}],
    ['卡片', surfaces.card, {}],
    ['浮层', surfaces.float, { boxShadow: 'var(--popmenu-shadow-elev)' }]
  ]
  return (
    <Part title="四级底色">
      <div
        className="grid grid-cols-2 gap-3 rounded-[12px] p-3 min-[641px]:grid-cols-4"
        style={{ background: hex(surfaces.shell) }}
      >
        {levels.map(([label, color, style]) => (
          <div
            key={label}
            className="rounded-[8px] px-3 py-3"
            style={{ background: hex(color), ...style }}
          >
            <div className="text-aux text-ink-fg">{label}</div>
            <div className="font-mono text-micro text-ink-fg-2">{hex(color)}</div>
          </div>
        ))}
      </div>
    </Part>
  )
}

function AccentAndCritical({ surfaces }: { surfaces: Surfaces }): React.ReactElement {
  const accent = color('--c-accent')
  const critical = color('--c-crit')
  const onAccent = color('--c-accent-fg')
  const rows: Array<[string, Rgb]> = [
    ['强调色', accent],
    ['紧急、出错、删除', critical]
  ]
  return (
    <Part title="强调色和红色">
      <div className="grid grid-cols-2 gap-3">
        {rows.map(([label, value]) => (
          <div key={label}>
            <div className="h-14 rounded-[8px]" style={{ background: hex(value) }} />
            <div className="mt-2 flex items-baseline justify-between text-aux">
              <span style={{ color: hex(value) }}>{label}</span>
              <span className="font-mono text-micro text-ink-fg-2">{hex(value)}</span>
            </div>
            <dl className="mt-1 text-aux text-ink-fg-2">
              <Ratio label="内容板上" value={contrast(value, surfaces.board)} />
              <Ratio label="卡片上" value={contrast(value, surfaces.card)} />
            </dl>
          </div>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-4">
        <Button size="sm">回复</Button>
        <StatusText tone="crit">紧急</StatusText>
        <span className="ml-auto text-aux tabular-nums text-ink-fg-2">
          按钮文字对比度 {contrast(onAccent, accent)}
        </span>
      </div>
    </Part>
  )
}

function Ratio({ label, value }: { label: string; value: string }): React.ReactElement {
  return (
    <div className="flex justify-between">
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  )
}

function Priorities({ board }: { board: Rgb }): React.ReactElement {
  return (
    <Part title="邮件优先级和对比度">
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {PRIORITIES.map(([tone, label]) => (
          <span key={tone} className="flex items-center gap-2">
            <StatusText tone={tone}>{label}</StatusText>
            <span className="text-aux tabular-nums text-ink-fg-3">
              {contrast(color(`--c-${tone}`), board)}
            </span>
          </span>
        ))}
      </div>
    </Part>
  )
}

function FontSizes(): React.ReactElement {
  const rows: Array<[string, string, string]> = [
    ['subj', 'text-subj font-semibold', '发布排期需要今天定下来'],
    ['lead', 'text-lead font-medium', '分组标题 Section title'],
    ['body', 'text-body', '正文和列表标题 Body text'],
    ['aux', 'text-aux text-ink-fg-2', '辅助说明 Supporting text'],
    ['meta', 'text-meta text-ink-fg-2', '10:24  128 KB'],
    ['micro', 'text-micro text-ink-fg-2', 'ENG-2041']
  ]
  return (
    <Part title="字号">
      <div className="grid gap-1.5">
        {rows.map(([size, className, sample]) => (
          <div key={className} className="flex items-baseline gap-4">
            <span className="w-6 shrink-0 text-right text-aux tabular-nums text-ink-fg-3">
              {parseInt(readVar(`--fs-${size}`))}
            </span>
            <span className={className}>{sample}</span>
          </div>
        ))}
      </div>
    </Part>
  )
}

function Radii(): React.ReactElement {
  return (
    <Part title="圆角">
      <div className="flex flex-wrap gap-6">
        {RADII.map(([name, use]) => (
          <div key={name} className="text-aux text-ink-fg-2">
            <div className="mb-2 size-10 bg-ink-fg/10" style={{ borderRadius: `var(${name})` }} />
            <div className="tabular-nums text-ink-fg">{parseInt(readVar(name))}</div>
            {use}
          </div>
        ))}
      </div>
    </Part>
  )
}
