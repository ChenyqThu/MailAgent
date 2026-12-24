import { defineCollection } from 'astro:content'
// Import z from astro/zod (the non-deprecated source on Astro 6). Astro 6
// deprecated the `z` re-export from 'astro:content', and its `z.infer<>`
// namespace usage failed typecheck (ts2503). astro/zod is the supported path.
import { z } from 'astro/zod'
import { docsLoader, i18nLoader } from '@astrojs/starlight/loaders'
import { docsSchema, i18nSchema } from '@astrojs/starlight/schema'
import { glob } from 'astro/loaders'
import { COLORS, PRESETS, SHAPES, type Color, type Shape } from './components/landing/looks'

/**
 * Content collections (Astro 6 + Starlight 0.40).
 *
 *  - `docs`    : Starlight's docs collection (101 + agent guides). Uses the
 *                official docsLoader + docsSchema. Files live in
 *                src/content/docs/** (zh root) and src/content/docs/en/**.
 *  - `i18n`    : words Starlight itself doesn't translate (search results).
 *  - `landing` : homepage copy, one YAML per locale under
 *                src/content/landing/*.yaml.
 */

const lines = z.array(z.string())
const says = z.object({ name: z.string(), says: z.string() })
const scene = z.object({ time: z.string(), title: lines, body: z.string() })

/** 列表里能用哪几个筛选看到它 */
const flags = z.array(z.enum(['need', 'unread', 'flagged']))
const answer = z.object({ step: z.string(), a: z.string() })
const phoneApp = z.object({
  label: z.string(),
  tabs: z.object({ today: z.string(), mail: z.string(), teams: z.string(), calendar: z.string(), search: z.string() }),
  date: z.string(),
  brief: z.string(),
  briefOne: z.string(),
  briefClear: z.string(),
  cards: z
    .array(
      z.object({
        kind: z.enum(['send', 'answer', 'start']),
        label: z.string(),
        wait: z.string(),
        title: z.string(),
        why: z.string(),
        body: z.string().optional(),
        options: z.array(z.object({ text: z.string(), undo: z.string() })),
      })
    )
    .length(3),
  toReply: z.string(),
  toReplyNote: z.string(),
  undo: z.string(),
  ask: z.string(),
  back: z.string(),
  filters: z.object({ need: z.string(), all: z.string(), unread: z.string(), flagged: z.string() }),
  chatFilters: z.object({ need: z.string(), all: z.string(), unread: z.string() }),
  // 第二封也出现在「今日」的「要回的邮件」里
  mails: z.array(
    z.object({
      from: z.string(),
      at: z.string(),
      subject: z.string(),
      text: z.string(),
      level: z.enum(['critical', 'important', 'normal', 'low']),
      action: z.string(),
      flags,
      summary: z.string(),
      lines,
    })
  ),
  chats: z.array(
    z.object({
      name: z.string(),
      initial: z.string(),
      at: z.string(),
      text: z.string(),
      flags,
      summary: z.string(),
      lines: z.array(z.object({ who: z.string(), text: z.string() })),
    })
  ),
  weekdays: lines.length(7),
  agenda: z.array(
    z.object({
      day: z.string(),
      items: z.array(z.object({ from: z.string(), to: z.string(), title: z.string(), place: z.string() })),
    })
  ),
  search: z.object({ placeholder: z.string(), tip: z.string(), none: z.string(), noneTip: z.string() }),
  assistant: z.object({
    title: z.string(),
    welcome: z.string(),
    placeholder: z.string(),
    close: z.string(),
    fresh: z.string(),
    send: z.string(),
    // sent 是给周岚的回信发出之后的说法
    answers: z.array(answer.extend({ q: z.string(), sent: z.string().optional() })),
    other: answer,
  }),
})

const landingSchema = z.object({
  seo: z.object({ title: z.string(), description: z.string() }),
  nav: z.object({
    bound: z.string(),
    phone: z.string(),
    guide: z.string(),
  }),
  agent: z.object({ label: z.string(), tip: z.string(), names: z.record(z.enum(PRESETS.map((p) => p.id)), z.string()) }),
  hero: z.object({
    title: lines,
    sub: z.string(),
    mac: z.string(),
    win: z.string(),
    macExtra: z.string(),
    winExtra: z.string(),
    copyLink: z.string(),
    copied: z.string(),
    phoneExtra: z.string(),
    iphone: z.string(),
    notes: z.array(z.object({ from: z.string(), text: z.string() })).length(3),
  }),
  deck: z.object({
    rail: lines.length(7),
    date: z.string(),
    looked: z.string(),
    headBoth: z.string(),
    headAsks: z.string(),
    headReady: z.string(),
    headNone: z.string(),
    section: z.string(),
    quickAdd: z.string(),
    open: z.string(),
    noAttachments: z.string(),
    note: z.string(),
    noted: z.string(),
    more: z.string(),
    replies: z.object({
      title: z.string(),
      count: z.string(),
      actions: lines.length(3),
      rows: z.array(z.object({ text: z.string(), note: z.string(), from: z.string() })),
    }),
    recommended: z.string(),
    aside: z.string(),
    edit: z.string(),
    edited: z.string(),
    sources: z.string(),
    draft: z.string(),
    queued: z.string(),
    seconds: z.string(),
    undo: z.string(),
    sent: z.string(),
    unsent: z.string(),
    chose: z.string(),
    setAside: z.string(),
    hint: z.string(),
    hintLeft: z.string(),
    emptyTitle: z.string(),
    emptyHint: z.string(),
    again: z.string(),
    cards: z.array(
      z.object({
        kind: z.enum(['send', 'start', 'answer']),
        chip: z.string(),
        meta: z.string(),
        title: z.string(),
        body: z.string(),
        to: z.string().optional(),
        subject: z.string().optional(),
        text: z.string().optional(),
        sources: z
          .array(z.object({ icon: z.enum(['mail', 'teams', 'calendar', 'matters']), text: z.string() }))
          .optional(),
        options: lines,
      })
    ),
  }),
  mail: scene.extend({
    inbox: z.string(),
    compose: z.string(),
    tabs: lines.length(2),
    count: z.string(),
    sort: z.object({ date: z.string(), importance: z.string() }),
    levels: z.object({
      critical: z.string(),
      important: z.string(),
      normal: z.string(),
      low: z.string(),
    }),
    tools: z.object({ reply: z.string(), linked: z.string() }),
    belongs: z.string(),
    matter: z.string(),
    analysisLabel: z.string(),
    replyActions: lines.length(2),
    facts: z.object({ priority: z.string(), action: z.string() }),
    letter: z.string(),
    summaryLabel: z.string(),
    summary: z.string(),
    replyLabel: z.string(),
    reply: z.string(),
    // 按重要性排好的顺序；at 决定动画开始前谁在上面
    rows: z
      .array(
        z.object({
          from: z.string(),
          initials: z.string(),
          subject: z.string(),
          text: z.string(),
          at: z.string(),
          level: z.enum(['critical', 'important', 'normal', 'low']),
          action: z.string(),
        })
      )
      .length(5),
  }),
  matter: scene.extend({
    name: z.string(),
    state: z.string(),
    goalLabel: z.string(),
    goal: z.string(),
    dueLabel: z.string(),
    due: z.string(),
    waitingLabel: z.string(),
    waiting: z.string(),
    groups: z.object({ mine: z.string(), others: z.string() }),
    mine: z.string(),
    others: z.string(),
    panels: z.array(z.object({ name: z.string(), count: z.number().optional() })),
    recent: z.string(),
    addProgress: z.string(),
    // 纸片上的原话，和归到事项页以后的那一条
    scraps: z
      .array(
        z.object({
          icon: z.enum(['mail', 'teams', 'calendar']),
          source: z.string(),
          text: z.string(),
          entry: z.string(),
          when: z.string(),
        })
      )
      .length(3),
  }),
  task: scene.extend({
    placeholder: z.string(),
    hand: z.string(),
    filters: lines.length(3),
    grouping: z.string(),
    me: z.string(),
    source: z.string(),
    counter: z.string(),
    say: z.string(),
    name: z.string(),
    byAgent: z.string(),
    running: z.string(),
    done: z.string(),
    groups: z.array(
      z.object({ name: z.string(), items: z.array(z.object({ text: z.string(), note: z.string() })) })
    ),
    steps: z.string(),
    stop: z.string(),
    stopped: z.string(),
    resume: z.string(),
    plan: lines.length(4),
    doc: z.object({ title: z.string(), head: lines.length(4), rows: z.array(lines.length(4)), note: z.string() }),
  }),
  bound: scene.extend({
    ask: z.string(),
    careful: says,
    proactive: says,
    try: z.string(),
    tryTouch: z.string(),
    lanes: z.object({ do: z.string(), ask: z.string(), skip: z.string() }),
    // 「主动」档下 moves 全部直接做，这里只写「谨慎」档落在哪一栏
    moves: z.array(z.object({ text: z.string(), careful: z.enum(['do', 'ask', 'skip']) })),
    always: z.array(z.object({ text: z.string(), says: z.string() })),
  }),
  phone: scene.extend({
    honest: z.string(),
    try: z.string(),
    note: z.string().optional(),
    get: z.object({ scan: z.string(), needs: z.string(), button: z.string(), guide: z.string() }),
    app: phoneApp,
  }),
  night: scene.extend({
    honest: z.string(),
    quiet: z.object({ label: z.string(), helper: z.string(), from: z.string(), until: z.string(), to: z.string() }),
  }),
  morning: scene.extend({ icons: z.string() }),
  looks: z.object({
    style: z.string(),
    styles: z.object({ plush: z.string(), flat: z.string() }),
    shape: z.string(),
    shapes: z.record(z.enum(Object.keys(SHAPES) as [Shape, ...Shape[]]), z.string()),
    color: z.string(),
    colors: z.record(z.enum(Object.keys(COLORS) as [Color, ...Color[]]), z.string()),
  }),
  footer: z.object({ license: z.string(), sample: z.string() }),
})

export const collections = {
  docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }),
  i18n: defineCollection({ loader: i18nLoader(), schema: i18nSchema() }),
  landing: defineCollection({
    // generateId preserves the filename stem VERBATIM (incl. case), so
    // getEntry('landing','zh-CN') matches zh-CN.yaml. The default glob id
    // slugifies (lowercases) → 'zh-cn', which would silently miss.
    loader: glob({
      pattern: '*.yaml',
      base: './src/content/landing',
      generateId: ({ entry }) => entry.replace(/\.ya?ml$/, ''),
    }),
    schema: landingSchema,
  }),
}

export type LandingData = z.infer<typeof landingSchema>
