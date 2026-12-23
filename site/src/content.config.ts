import { defineCollection } from 'astro:content'
// Import z from astro/zod (the non-deprecated source on Astro 6). Astro 6
// deprecated the `z` re-export from 'astro:content', and its `z.infer<>`
// namespace usage failed typecheck (ts2503). astro/zod is the supported path.
import { z } from 'astro/zod'
import { docsLoader } from '@astrojs/starlight/loaders'
import { docsSchema } from '@astrojs/starlight/schema'
import { glob } from 'astro/loaders'

/**
 * Content collections (Astro 6 + Starlight 0.40).
 *
 *  - `docs`    : Starlight's docs collection (101 + agent guides). Uses the
 *                official docsLoader + docsSchema. Files live in
 *                src/content/docs/** (zh root) and src/content/docs/en/**.
 *  - `landing` : homepage copy, one YAML per locale under
 *                src/content/landing/*.yaml.
 */

const lines = z.array(z.string())
const says = z.object({ name: z.string(), says: z.string() })
const scene = z.object({ time: z.string(), title: lines, body: z.string() })

const landingSchema = z.object({
  seo: z.object({ title: z.string(), description: z.string() }),
  nav: z.object({
    bound: z.string(),
    guide: z.string(),
    download: z.string(),
    language: z.string(),
  }),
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
    bot: z.string(),
    notes: z.array(z.object({ from: z.string(), text: z.string() })).length(3),
  }),
  deck: z.object({
    rail: lines.length(6),
    headBoth: z.string(),
    headAsks: z.string(),
    headReady: z.string(),
    headNone: z.string(),
    section: z.string(),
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
  day: z.array(scene),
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
  night: scene.extend({ honest: z.string() }),
  morning: scene.extend({ icons: z.string() }),
  footer: z.object({ license: z.string(), sample: z.string() }),
})

export const collections = {
  docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }),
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
