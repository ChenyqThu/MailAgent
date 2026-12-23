// Sprint 20 — BlockRenderer：渲染 ReportDoc.blocks[]（types.ts ReportBlock 契约）。
// 一 block 一组件；未知类型优雅降级。移植自 ~/Downloads/agents/blocks.jsx。
//
// 固定渲染：layout=console / rowStyle=list / aiSummary=hover / dense（用户定稿）。
// section 与其后续 email_item / callout / kos_context / action_suggestion 收拢进
// 一个 <section> 容器。
import type React from 'react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type {
  ReportActionSuggestionBlock,
  ReportBlock,
  ReportCalloutBlock,
  ReportChecklistBlock,
  ReportEmailItemBlock,
  ReportHeaderBlock,
  ReportImageBlock,
  ReportKeyPointsBlock,
  ReportKosContextBlock,
  ReportMarkdownBlock,
  ReportMatterItemBlock,
  ReportMetricDeltaBlock,
  ReportOverviewBlock,
  ReportProgressBlock,
  ReportQuoteBlock,
  ReportSectionBlock,
  ReportStatRowBlock,
  ReportTimelineBlock,
  ReportTrendBlock
} from '@shared/api/types'
import { validateReportBlocks } from '@shared/api/reportBlocks'
import { MatterItemBlock } from '@shared/components/reports/MatterItemBlock'
import { cn } from '@shared/lib/cn'
import { type RenderCtx, priorityTone, scrollToEmail } from './lib'
import { ReportIcon } from './primitives'
import {
  ChecklistBlock,
  ImageBlock,
  MetricDeltaBlock,
  ProgressBlock,
  QuoteBlock,
  TimelineBlock
} from './blocks/ArtifactBlocks'
import { EmailItemBlock } from './blocks/EmailItemBlock'
import {
  ActionSuggestionBlock,
  CalloutBlock,
  KeyPointsBlock,
  KosContextBlock,
  MarkdownBlock
} from './blocks/InsightBlocks'
import {
  HeaderBlock,
  OverviewBlock,
  SectionHeader,
  SectionSummary,
  StatRowBlock
} from './blocks/ReportHeaderBlocks'
import { DividerBlock, TrendBlock, UnknownBlock } from './blocks/TrendAndMiscBlocks'

type OpenSource = (suggestion: ReportActionSuggestionBlock) => (() => void) | undefined

function renderLeaf(
  block: ReportBlock,
  key: number,
  ctx: RenderCtx,
  sourceOf: OpenSource
): React.ReactElement {
  switch (block.type) {
    case 'header':
      return <HeaderBlock key={key} block={block as ReportHeaderBlock} />
    case 'overview':
      return <OverviewBlock key={key} block={block as ReportOverviewBlock} />
    case 'stat_row':
      return <StatRowBlock key={key} block={block as ReportStatRowBlock} ctx={ctx} />
    case 'key_points':
      return <KeyPointsBlock key={key} block={block as ReportKeyPointsBlock} />
    case 'callout':
      return <CalloutBlock key={key} block={block as ReportCalloutBlock} />
    case 'kos_context':
      return <KosContextBlock key={key} block={block as ReportKosContextBlock} />
    case 'action_suggestion':
      return (
        <ActionSuggestionBlock
          key={key}
          block={block as ReportActionSuggestionBlock}
          onSource={sourceOf(block as ReportActionSuggestionBlock)}
        />
      )
    case 'trend':
      return <TrendBlock key={key} block={block as ReportTrendBlock} />
    case 'markdown':
      return <MarkdownBlock key={key} block={block as ReportMarkdownBlock} />
    case 'timeline':
      return <TimelineBlock key={key} block={block as ReportTimelineBlock} />
    case 'checklist':
      return <ChecklistBlock key={key} block={block as ReportChecklistBlock} />
    case 'progress':
      return <ProgressBlock key={key} block={block as ReportProgressBlock} />
    case 'quote':
      return <QuoteBlock key={key} block={block as ReportQuoteBlock} />
    case 'metric_delta':
      return <MetricDeltaBlock key={key} block={block as ReportMetricDeltaBlock} />
    case 'image':
      return <ImageBlock key={key} block={block as ReportImageBlock} />
    // S5 事项进展条目。渲染器住 components/reports/（事项条目不是 /agents 页的原子，
    // 它跟着报告块契约走）；这里只做分发。
    case 'matter_item':
      return <MatterItemBlock key={key} block={block as ReportMatterItemBlock} />
    case 'divider':
      return <DividerBlock key={key} />
    default:
      return <UnknownBlock key={key} block={block} />
  }
}

const _SECTION_CHILDREN = new Set([
  'email_item',
  'callout',
  'kos_context',
  'action_suggestion',
  'trend',
  'markdown',
  'timeline',
  'checklist',
  'progress',
  'quote',
  'metric_delta',
  'image'
])

const _ROW_BLOCKS = new Set(['email_item', 'matter_item', 'action_suggestion'])

/** 相邻的行合成一组，组内不留间距；其他块各自成组。 */
function renderRows(
  items: ReportBlock[],
  ctx: RenderCtx,
  sourceOf: OpenSource
): React.ReactElement[] {
  const groups: React.ReactElement[] = []
  let rows: React.ReactElement[] = []
  const flush = (): void => {
    if (!rows.length) return
    groups.push(
      <div key={`rows-${groups.length}`} className="flex flex-col">
        {rows}
      </div>
    )
    rows = []
  }
  items.forEach((it, k) => {
    const node =
      it.type === 'email_item' ? (
        <EmailItemBlock key={k} block={it as ReportEmailItemBlock} ctx={ctx} />
      ) : (
        renderLeaf(it, k, ctx, sourceOf)
      )
    if (_ROW_BLOCKS.has(it.type)) rows.push(node)
    else {
      flush()
      groups.push(node)
    }
  })
  flush()
  return groups
}

// ─── section group — 折叠容器 ────────────────────────────────────────────────
// 除了「需要你亲自关注」，其余分段默认折叠：只留标题、汇总一句话和邮件数，不被海量
// FYI / 已处理刷屏。summary 折叠时也显示（它是浓缩结论，不是长列表）；email 列表只在展开时渲染。
function SectionGroup({
  sec,
  items,
  ctx,
  expanded,
  onToggle,
  sourceOf,
  headsRows
}: {
  sec: ReportSectionBlock
  items: ReportBlock[]
  ctx: RenderCtx
  expanded: boolean
  onToggle: () => void
  sourceOf: OpenSource
  /** 事项条目不收进分段（收起时会看不到），紧跟在后面时要和标题挨着。 */
  headsRows: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const collapsed = !expanded
  const emails = items.filter((it) => it.type === 'email_item') as ReportEmailItemBlock[]
  const total = emails.length
  // 简单统计：priority 非 neutral（紧急 / 重要）的封数 —— 该组里值得优先看的"重点"数。
  const flagged = emails.filter((e) => priorityTone(e.priority) !== 'neutral').length
  // 有邮件列表才折叠；纯文字概述的 section（周 / 月报 email_refs 留空）无列表可展开，
  // 直接常显，不挂无效的展开箭头。
  const collapsible = total > 0

  const headerBody = (
    <>
      <div className="min-w-0 flex-1">
        <SectionHeader block={sec} ctx={ctx} />
      </div>
      {collapsible && (
        <>
          <span className="shrink-0 whitespace-nowrap text-aux tabular-nums text-ink-fg-2">
            {t('agents.block.emailCount', { total })}
            {flagged > 0 ? ` · ${t('agents.block.flaggedCount', { flagged })}` : ''}
          </span>
          <ReportIcon
            name={collapsed ? 'chevrondown' : 'chevronup'}
            size={16}
            style={{ color: 'rgb(var(--ink-fg-2))', flexShrink: 0 }}
          />
        </>
      )}
    </>
  )

  return (
    <section className={cn('flex flex-col gap-2 pt-2', headsRows && '-mb-3')}>
      {collapsible ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          className="flex w-full items-center gap-2 rounded-[var(--r-tag)] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
        >
          {headerBody}
        </button>
      ) : (
        <div className="flex items-center gap-2">{headerBody}</div>
      )}
      {sec.summary && <SectionSummary text={sec.summary} ctx={ctx} />}
      {items.length > 0 && !(collapsible && collapsed) && (
        <div className="flex flex-col gap-3">{renderRows(items, ctx, sourceOf)}</div>
      )}
    </section>
  )
}

// 把 blocks[] 折成"段"（命令式扫描的结果）：section 组 / 顶层 callout 组 / 顶层 leaf。
// 与原 while 扫描语义逐字对齐，仅把结果物化成数据（再 map 渲染）。key 仍是各段起始索引 i。
type RenderSegment =
  | { kind: 'section'; key: number; sec: ReportSectionBlock; items: ReportBlock[] }
  | { kind: 'callout-group'; key: number; group: ReportBlock[] }
  | { kind: 'rows'; key: number; items: ReportBlock[] }
  | { kind: 'leaf'; key: number; block: ReportBlock }

/** 「需要你亲自关注」这一段。判据和 src/reports/assembler.py 的 _is_attention_section 一致。 */
function isAttentionSection(sec: ReportSectionBlock): boolean {
  const id = (sec.id ?? '').trim().toLowerCase()
  return id === 'attention' || id === 'alert' || sec.icon?.trim().toLowerCase() === 'alert'
}

interface BlockLayout {
  segments: RenderSegment[]
  // email_item internal_id → 所属 section 段的 key（仅 section 内 email_item；顶层 email_item 不入表）。
  emailToSection: Map<number, number>
}

function planBlocks(blocks: ReportBlock[]): BlockLayout {
  const segments: RenderSegment[] = []
  const emailToSection = new Map<number, number>()
  let i = 0
  while (i < blocks.length) {
    const b = blocks[i]
    if (b.type === 'section') {
      const sec = b as ReportSectionBlock
      const items: ReportBlock[] = []
      let j = i + 1
      while (j < blocks.length && _SECTION_CHILDREN.has(blocks[j].type)) {
        const child = blocks[j]
        items.push(child)
        if (child.type === 'email_item') {
          emailToSection.set((child as ReportEmailItemBlock).internal_id, i)
        }
        j++
      }
      segments.push({ kind: 'section', key: i, sec, items })
      i = j
    } else if (b.type === 'callout') {
      // 连续顶层 callout 收成一组，组内间距收紧（"几个核心"成组陈列，而非松散卡片）。
      const group: ReportBlock[] = []
      let j = i
      while (j < blocks.length && blocks[j].type === 'callout') {
        group.push(blocks[j])
        j++
      }
      segments.push({ kind: 'callout-group', key: i, group })
      i = j
    } else if (_ROW_BLOCKS.has(b.type)) {
      let j = i + 1
      while (j < blocks.length && _ROW_BLOCKS.has(blocks[j].type)) j++
      segments.push({ kind: 'rows', key: i, items: blocks.slice(i, j) })
      i = j
    } else {
      segments.push({ kind: 'leaf', key: i, block: b })
      i++
    }
  }
  return { segments, emailToSection }
}

export function BlockRenderer({
  blocks,
  ctx
}: {
  blocks: ReportBlock[]
  ctx: RenderCtx
}): React.ReactElement {
  // 受控折叠态，只记和默认不同的段；key = section 段起始索引（planBlocks 里的 i）。
  const [toggled, setToggled] = useState<ReadonlySet<number>>(() => new Set())
  const [pendingScrollId, setPendingScrollId] = useState<number | null>(null)

  const safeBlocks = useMemo(() => validateReportBlocks(blocks), [blocks])
  const { segments, emailToSection } = useMemo(() => planBlocks(safeBlocks), [safeBlocks])
  const expanded = useMemo(() => {
    const open = new Set<number>()
    for (const seg of segments) {
      if (seg.kind === 'section' && isAttentionSection(seg.sec) !== toggled.has(seg.key)) {
        open.add(seg.key)
      }
    }
    return open
  }, [segments, toggled])

  const handleToggle = useCallback((key: number) => {
    setToggled((s) => {
      const n = new Set(s)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })
  }, [])

  // 跳转包装：目标 email 在某折叠 section 内 → 先展开该 section（受控），再排队滚动。
  // 顶层 / 无映射的 email_item 锚点本就在 DOM，直接排队滚动即可。
  const handleJump = useCallback(
    (id: number) => {
      const secKey = emailToSection.get(id)
      if (secKey != null && !expanded.has(secKey)) handleToggle(secKey)
      setPendingScrollId(id)
    },
    [emailToSection, expanded, handleToggle]
  )

  // DOM commit 后再滚动：依赖 expanded 让"展开 section 引发的重渲染"提交后才执行，
  // 此时目标 email_item 锚点已挂载 → getElementById 命中（不靠 rAF 猜时序）。
  // 滚动后清 pendingScrollId（响应"展开 commit"这一异步信号、做一次性副作用），
  // 是 effect 的合理用法；render 期间替代会改写 ref/触 react-hooks/refs。React Compiler 迁移债。
  useEffect(() => {
    if (pendingScrollId == null) return
    scrollToEmail(pendingScrollId)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPendingScrollId(null)
  }, [pendingScrollId, expanded])

  // 建议块的「溯源」指向它引的第一封邮件；这份报告里没有那封邮件时不出按钮。
  const emails = useMemo(
    () =>
      new Map(
        safeBlocks
          .filter((b): b is ReportEmailItemBlock => b.type === 'email_item')
          .map((b) => [b.internal_id, b])
      ),
    [safeBlocks]
  )
  const sourceOf: OpenSource = (suggestion) => {
    const email = emails.get(suggestion.internal_ids?.[0] ?? -1)
    return email ? () => ctx.onOpenEmail(email) : undefined
  }

  // 给 section 及其子块的 ctx 覆盖 onJump（SectionSummary 直接读 ctx.onJump）。
  const childCtx = useMemo(() => ({ ...ctx, onJump: handleJump }), [ctx, handleJump])

  return (
    <div className="flex flex-col gap-5">
      {segments.map((seg, index) => {
        if (seg.kind === 'section') {
          return (
            <SectionGroup
              key={seg.key}
              sec={seg.sec}
              items={seg.items}
              ctx={childCtx}
              expanded={expanded.has(seg.key)}
              onToggle={() => handleToggle(seg.key)}
              sourceOf={sourceOf}
              headsRows={seg.items.length === 0 && segments[index + 1]?.kind === 'rows'}
            />
          )
        }
        if (seg.kind === 'callout-group') {
          return (
            <div key={seg.key} className="flex flex-col gap-2">
              {seg.group.map((c, k) => renderLeaf(c, k, childCtx, sourceOf))}
            </div>
          )
        }
        if (seg.kind === 'rows') {
          return (
            <div key={seg.key} className="flex flex-col gap-3">
              {renderRows(seg.items, childCtx, sourceOf)}
            </div>
          )
        }
        return renderLeaf(seg.block, seg.key, childCtx, sourceOf)
      })}
    </div>
  )
}
