// 两套外观并排。每一栏把自己的变量写在容器上，里面用的是同一批真实组件。

import type { CSSProperties, ReactNode } from 'react'

import { Button } from '@shared/components/ui/button'
import { StatusText } from '@shared/components/ui/StatusText'

import type { LookName, Settings } from './look'
import { contrast, hex, paint, readVars, type Rgb, type Vars } from './tokens'

const COLUMNS: Array<[LookName, string]> = [
  ['now', '现在'],
  ['next', '新版']
]

const PRIORITIES = [
  ['crit', '紧急'],
  ['urg', '较急'],
  ['impt', '重要'],
  ['norm', '一般'],
  ['low', '低']
] as const

interface Side {
  look: LookName
  vars: Vars
  shell: Rgb
  board: Rgb
  card: Rgb
  float: Rgb
}

function readSide(look: LookName): Side {
  const vars = readVars(look)
  const base = `rgb(${vars['--ink-0']})`
  const shellLayers = look === 'now' ? [base, vars['--glass-base']!] : [base]
  const boardLayers = [
    ...shellLayers,
    look === 'now' ? vars['--tier-detail']! : `rgb(${vars['--ink-1']})`
  ]
  return {
    look,
    vars,
    shell: paint(...shellLayers),
    board: paint(...boardLayers),
    card: paint(...boardLayers, vars['--surface-card']!),
    float: paint(`rgb(${vars['--ink-2']})`)
  }
}

export function Foundations({ settings }: { settings: Settings }): React.ReactElement {
  // settings 变了就重新读一遍；读取是同步的，不会闪。
  const sides = COLUMNS.map(([look]) => readSide(look))
  return (
    <div
      className="grid gap-6 min-[1000px]:grid-cols-2"
      key={`${settings.theme}-${settings.accent}`}
    >
      {sides.map((side, i) => (
        <div
          key={side.look}
          className="rounded-[12px] p-6 text-ink-fg"
          style={{ ...(side.vars as CSSProperties), background: hex(side.board) }}
        >
          <h3 className="mb-6 text-aux font-semibold text-ink-fg-2">{COLUMNS[i]![1]}</h3>
          <div className="grid gap-8">
            <Levels side={side} />
            <AccentAndCritical side={side} />
            <Priorities side={side} />
            <FontSizes side={side} />
            <Radii look={side.look} />
          </div>
        </div>
      ))}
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

function Levels({ side }: { side: Side }): React.ReactElement {
  const levels: Array<[string, Rgb, CSSProperties]> = [
    ['外壳', side.shell, {}],
    ['内容板', side.board, {}],
    ['卡片', side.card, {}],
    ['浮层', side.float, { boxShadow: side.vars['--popmenu-shadow-elev'] }]
  ]
  return (
    <Part title="四级底色">
      <div
        className="grid grid-cols-2 gap-3 rounded-[12px] p-3 min-[641px]:grid-cols-4"
        style={{ background: hex(side.shell) }}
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

function AccentAndCritical({ side }: { side: Side }): React.ReactElement {
  const accent = paint(`rgb(${side.vars['--c-accent']})`)
  const critical = paint(`rgb(${side.vars['--c-crit']})`)
  const onAccent = paint(`rgb(${side.vars['--c-accent-fg']})`)
  const rows: Array<[string, Rgb]> = [
    ['强调色', accent],
    ['紧急', critical]
  ]
  return (
    <Part title="强调色和紧急">
      <div className="grid grid-cols-2 gap-3">
        {rows.map(([label, color]) => (
          <div key={label}>
            <div className="h-14 rounded-[8px]" style={{ background: hex(color) }} />
            <div className="mt-2 flex items-baseline justify-between text-aux">
              <span style={{ color: hex(color) }}>{label}</span>
              <span className="font-mono text-micro text-ink-fg-2">{hex(color)}</span>
            </div>
            <dl className="mt-1 text-aux text-ink-fg-2">
              <Ratio label="内容板上" value={contrast(color, side.board)} />
              <Ratio label="卡片上" value={contrast(color, side.card)} />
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

function Priorities({ side }: { side: Side }): React.ReactElement {
  return (
    <Part title="邮件优先级和对比度">
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {PRIORITIES.map(([tone, label]) => (
          <span key={tone} className="flex items-center gap-2">
            <StatusText tone={tone}>{label}</StatusText>
            <span className="text-aux tabular-nums text-ink-fg-3">
              {contrast(paint(`rgb(${side.vars[`--c-${tone}`]})`), side.board)}
            </span>
          </span>
        ))}
      </div>
    </Part>
  )
}

function FontSizes({ side }: { side: Side }): React.ReactElement {
  const aux = side.vars['--fs-aux']!
  const title = side.vars['--fs-subj']!
  const rows: Array<[string, string, string]> = [
    [title, 'text-subj font-semibold', '发布排期需要今天定下来'],
    ['15px', 'text-lead font-medium', '分组标题 Section title'],
    ['14px', 'text-body', '正文和列表标题 Body text'],
    [aux, 'text-aux text-ink-fg-2', '辅助说明 Supporting text'],
    ['12px', 'text-meta text-ink-fg-2', '10:24  128 KB'],
    ['11px', 'text-micro text-ink-fg-2', 'ENG-2041']
  ]
  return (
    <Part title="字号">
      <div className="grid gap-1.5">
        {rows.map(([size, className, sample]) => (
          <div key={className} className="flex items-baseline gap-4">
            <span className="w-6 shrink-0 text-right text-aux tabular-nums text-ink-fg-3">
              {parseInt(size)}
            </span>
            <span className={className}>{sample}</span>
          </div>
        ))}
      </div>
    </Part>
  )
}

function Radii({ look }: { look: LookName }): React.ReactElement {
  const sizes = look === 'now' ? [4, 5, 6, 7, 8, 9, 10, 12, 14] : [6, 8, 12]
  return (
    <Part title="圆角">
      <div className="flex flex-wrap gap-3">
        {sizes.map((size) => (
          <div key={size} className="text-center text-aux tabular-nums text-ink-fg-2">
            <div className="mb-1 size-10 bg-ink-fg/10" style={{ borderRadius: size }} />
            {size}
          </div>
        ))}
      </div>
    </Part>
  )
}
