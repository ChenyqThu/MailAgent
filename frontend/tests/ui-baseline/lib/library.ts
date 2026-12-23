// 资料库页专用的造数：不进数据库，只在浏览器里加到接口响应上。文件编号从 9000 起，
// 不会和隔离后端里的真文件撞。
import type { Page } from '@playwright/test'

import type {
  LibraryFile,
  LibraryFileDetail,
  LibraryFileText,
  LibraryFolderEntry,
  LibraryFolderPage,
  LibraryHistoryEntry,
  LibrarySearchResponse,
  LibraryTreeResponse
} from '../../../src/shared/api/types/library'
import { APP_URL, NOW_MS } from './constants'
import { patch } from './patch'

const NOW = Math.floor(NOW_MS / 1000)
const HOUR = 3600
const DAY = 24 * HOUR

export const BUSY = 'my-docs/handbook'
export const EMPTY = 'my-docs/drafts'
export const SHARED = '@team-share'
export const OFFLINE = '@travel-disk'

const LONG_MD =
  'Spring release handbook with every regional checklist, owner list and rollback note.md'

const MD_BODY = `---
title: Release guide
summary: How a release goes out, step by step
tags: [release, guide]
---
# Release guide

A release goes out on **Thursday**. Read the whole page once before you start.

## Before the release

1. Freeze the branch on Wednesday evening.
2. Ask the owner of every open item for a yes or a no.
3. Write the notes. Keep them short.

> Nothing ships on a Friday.

## Who does what

| Step | Owner | Due |
| --- | --- | --- |
| Freeze | Ada Lin | Wednesday |
| Notes | Ben Ortiz | Wednesday |
| Announce | Chloe Park | Thursday |

## Rolling back

Run \`release rollback --last\` and tell the channel. A rollback takes about ten minutes.

${Array.from({ length: 8 }, (_, i) => `### Region ${i + 1}\n\nCheck the regional page, then the price list, then the contact address.`).join('\n\n')}
`

interface Seed extends Partial<LibraryFileDetail> {
  id: number
  filename: string
  text?: Partial<LibraryFileText>
}

const MIME: Record<string, string> = {
  md: 'text/markdown',
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  png: 'image/png',
  html: 'text/html',
  mp4: 'video/mp4',
  csv: 'text/csv',
  zip: 'application/zip'
}
const KIND: Record<string, LibraryFile['kind']> = {
  md: 'markdown',
  pdf: 'pdf',
  xlsx: 'office',
  docx: 'office',
  pptx: 'office',
  png: 'image',
  html: 'html',
  csv: 'text',
  icloud: 'placeholder'
}

const SEEDS: Seed[] = [
  { id: 9001, filename: 'release-guide.md', content: MD_BODY, mtime: NOW - 2 * HOUR },
  { id: 9002, filename: LONG_MD, content: '# Handbook\n\nOne line.\n', mtime: NOW - DAY },
  {
    id: 9003,
    filename: 'pricing-review.pdf',
    size_bytes: 2_400_000,
    mtime: NOW - 3 * DAY,
    created_by: 'main_agent',
    source: 'agent',
    text: {
      extractor: 'pdf_ocr',
      markdown:
        'Pricing review\n\nThe basic plan stays at the same price.\nThe team plan goes up by two.\fSecond page\n\nQuestions go to the pricing channel.'
    }
  },
  {
    id: 9004,
    filename: 'forecast.xlsx',
    size_bytes: 88_000,
    mtime: NOW - 40 * DAY,
    text: {
      extractor: 'anydoc',
      markdown:
        '| Month | Units | Cost |\n| --- | --- | --- |\n| March | 120 | 3,400 |\n| April | 140 | 3,900 |\n'
    }
  },
  { id: 9005, filename: 'roadshow.pptx', text_status: 'pending', mtime: NOW - 600 },
  {
    id: 9006,
    filename: 'scanned-contract.pdf',
    text_status: 'failed',
    size_bytes: 14_200_000,
    mtime: NOW - 400 * DAY
  },
  {
    id: 9007,
    filename: 'cover-photo.png',
    size_bytes: 42_000,
    mtime: NOW - 5 * DAY,
    text: { extractor: 'vision_ocr', markdown: 'Spring release\nThursday 10:00' }
  },
  { id: 9008, filename: 'landing-page.html', content: '<h1>Landing</h1>', mtime: NOW - 6 * DAY },
  {
    id: 9009,
    filename: 'walkthrough.mp4',
    text_status: 'unsupported',
    size_bytes: 210_000_000,
    mtime: NOW - 12 * DAY
  },
  { id: 9010, filename: 'archive-2024.zip', text_status: 'unsupported', mtime: NOW - 500 * DAY },
  { id: 9011, filename: 'lost-notes.md', status: 'missing', content: null, mtime: NOW - 20 * DAY },
  {
    id: 9012,
    filename: 'legacy-export.md',
    content: '# Export\n\nCaf\uFFFD list.\n',
    is_utf8: false,
    mtime: NOW - 700 * DAY
  },
  {
    id: 9013,
    filename: 'full-log.md',
    content: null,
    size_bytes: 6_300_000,
    mtime: NOW - 8 * DAY
  },
  {
    id: 9014,
    filename: 'offsite-agenda.icloud',
    text_status: 'unsupported',
    size_bytes: 180,
    mtime: NOW - 9 * DAY
  },
  {
    id: 9015,
    filename: 'pricing-review.md',
    source: 'derived',
    source_ref: '9003',
    content: '# Pricing review\n\nThe basic plan stays at the same price.\n',
    mtime: NOW - 2 * DAY
  },
  {
    id: 9016,
    filename: 'kickoff-recording.docx',
    source_ref: 'msteams:transcript:77',
    mtime: NOW - 4 * DAY,
    text: { extractor: 'anydoc', markdown: '# Kickoff\n\nAda opened the meeting.\n' }
  },
  {
    id: 9017,
    filename: 'stale-summary.docx',
    mtime: NOW - 1800,
    text: { extractor: 'anydoc', markdown: '# Summary\n\nOlder text.\n', stale: true }
  },
  // 只读的本机文件夹
  {
    id: 9030,
    filename: 'brand-colors.pdf',
    parent_path: SHARED,
    mount_id: 1,
    text: { extractor: 'pypdf', markdown: 'Brand colors' }
  },
  {
    id: 9031,
    filename: 'style-notes.md',
    parent_path: SHARED,
    mount_id: 1,
    content: '# Style notes\n\nShort sentences.\n'
  },
  // 废纸篓
  {
    id: 9040,
    filename: 'old-brief.md',
    status: 'trashed',
    content: '# Old brief\n\nNo longer used.\n',
    updated_at: NOW - 2 * DAY
  },
  {
    id: 9041,
    filename: 'duplicate-list.csv',
    status: 'trashed',
    updated_at: NOW - 28 * DAY
  }
]

function row(seed: Seed): LibraryFileDetail {
  const { text: _text, ...rest } = seed
  const ext = seed.filename.split('.').pop() ?? ''
  const parent = seed.parent_path ?? BUSY
  return {
    mount_id: 0,
    rel_path: `${parent}/${seed.filename}`,
    path: `${parent}/${seed.filename}`,
    parent_path: parent,
    kind: KIND[ext] ?? 'other',
    mime: MIME[ext] ?? null,
    size_bytes: 6_200,
    mtime: NOW - DAY,
    content_hash: `hash-${seed.id}`,
    source: 'user',
    source_ref: null,
    created_by: 'user',
    status: 'present',
    text_status: 'extracted',
    created_at: NOW - 60 * DAY,
    updated_at: NOW - DAY,
    content: null,
    is_utf8: seed.content == null ? null : true,
    ...rest
  }
}

const FILES = new Map(SEEDS.map((seed) => [seed.id, row(seed)]))
const inFolder = (path: string): LibraryFileDetail[] =>
  [...FILES.values()].filter((file) =>
    file.status === 'trashed' ? path === '.trash' : file.parent_path === path
  )

const SUBFOLDERS: Record<string, LibraryFolderEntry[]> = {
  [BUSY]: [
    { name: 'regions', path: `${BUSY}/regions`, file_count: 12 },
    {
      name: 'shared-templates-for-every-regional-team',
      path: `${BUSY}/shared-templates-for-every-regional-team`,
      file_count: 3
    }
  ]
}

const HISTORY: LibraryHistoryEntry[] = [
  ['user', 'Shortened the roll back part', 1, 6200],
  ['main_agent', 'Added the owner table', 26, 6900],
  ['external', null, 74, 5200],
  ['user', null, 24 * 12, 5200],
  ['user', 'First version', 24 * 400, 1800]
].map(([who, note, hours, bytes], i) => ({
  id: 700 - i,
  file_id: 9001,
  old_hash: null,
  new_hash: i === 0 ? 'hash-9001' : `old-${i}`,
  changed_by: who as string,
  change_note: note as string | null,
  session_id: null,
  message_id: null,
  created_at: NOW - (hours as number) * HOUR,
  snapshot_bytes: bytes as number
}))

function folderPage(path: string, query: URLSearchParams): LibraryFolderPage {
  const q = (query.get('q') ?? '').toLowerCase()
  const files = inFolder(path).filter((file) => file.filename.toLowerCase().includes(q))
  return {
    path,
    folders: SUBFOLDERS[path] ?? [],
    files,
    total: files.length,
    limit: 200,
    offset: 0,
    has_more: false
  }
}

const textOf = (id: number): LibraryFileText => {
  const file = FILES.get(id)!
  const seed = SEEDS.find((entry) => entry.id === id)!
  return {
    file_id: id,
    text_status: file.text_status ?? 'extracted',
    markdown: file.text_status === 'extracted' ? (file.content ?? '') : null,
    extractor: 'native',
    truncated: false,
    source_hash: file.content_hash,
    content_hash: file.content_hash,
    stale: false,
    hint: null,
    ...seed.text
  }
}

const fulfil = (data: unknown): { json: unknown } => ({
  json: { status: 'success', schema_version: 1, data, error: null, meta: {} }
})

/** 多出一个装满各种文件的文件夹、一个空文件夹、两个本机文件夹和废纸篓里的两个文件。 */
export async function withLibrary(page: Page): Promise<void> {
  await patch(page, '/api/library/tree', (data: LibraryTreeResponse) => {
    const node = (path: string, parent: string, name: string, count: number, mount = 0): void => {
      data.folders.push({ path, parent_path: parent, name, mount_id: mount, file_count: count })
    }
    node(BUSY, 'my-docs', 'handbook', inFolder(BUSY).length)
    for (const sub of SUBFOLDERS[BUSY]) node(sub.path, BUSY, sub.name, sub.file_count)
    node(EMPTY, 'my-docs', 'drafts', 0)
    node(SHARED, '', SHARED, 2, 1)
    node(OFFLINE, '', OFFLINE, 0, 2)
    const trash = data.folders.find((entry) => entry.path === '.trash')
    if (trash) trash.file_count = 2
    else node('.trash', '', '.trash', 2)
    data.mounts = [
      { id: 1, label: 'team-share', path: SHARED, mode: 'ro', status: 'ok', file_count: 2 },
      {
        id: 2,
        label: 'travel-disk',
        path: OFFLINE,
        mode: 'rw',
        status: 'unavailable',
        file_count: 0
      }
    ]
  })

  const origin = new URL(APP_URL).origin
  await page.route(
    (url) => url.origin === origin && url.pathname.startsWith('/api/library/'),
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      const url = new URL(route.request().url())
      const path = url.pathname.slice('/api/library/'.length)
      const folder = url.searchParams.get('path') ?? ''
      if (path === 'folder' && [BUSY, EMPTY, SHARED, '.trash'].includes(folder))
        return route.fulfill(fulfil(folderPage(folder, url.searchParams)))
      const match = /^file\/(9\d{3})(?:\/(text|history|inline))?(?:\/(\d+))?$/.exec(path)
      if (match === null) return route.fallback()
      const id = Number(match[1])
      if (match[2] === undefined) return route.fulfill(fulfil(FILES.get(id)))
      if (match[2] === 'text') return route.fulfill(fulfil(textOf(id)))
      if (match[2] === 'inline')
        return route.fulfill({ contentType: 'image/svg+xml', body: PICTURE })
      if (match[3] === undefined) return route.fulfill(fulfil(id === 9001 ? HISTORY : []))
      const entry = HISTORY.find((item) => item.id === Number(match[3]))
      return route.fulfill(
        fulfil({
          ...entry,
          content_snapshot: '# Release guide\n\nA release goes out on Thursday.\n'
        })
      )
    }
  )
}

const PICTURE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600"><rect width="960" height="600" fill="#7d9ec4"/><circle cx="700" cy="180" r="80" fill="#f2e3b3"/><path d="M0 600 320 260 560 500 700 380 960 600z" fill="#41607f"/></svg>'

/** 两个事项挂着这份资料。 */
export async function withRelations(page: Page): Promise<void> {
  await patch(page, '/api/matters/links/by-resource', (data) => {
    for (const key of ['library:9001', 'library:9015'])
      data.results[key] = ['Launch v2 onboarding', 'Vendor contract renewal'].map((title, i) => ({
        public_id: `sample-${i}`,
        title,
        status: 'active',
        health: 'on_track',
        priority: 'normal',
        link_id: i + 1,
        resource_id: 1,
        pinned: false,
        sub_state: 'none',
        archived_at: null,
        available: true
      }))
  })
}

/** 这份文件来自一场 Teams 会议的转录。 */
export async function withTeamsSource(page: Page): Promise<void> {
  const origin = new URL(APP_URL).origin
  await page.route(
    (url) => url.origin === origin && url.pathname === '/api/teams/library-ref',
    (route) =>
      route.fulfill(
        fulfil({
          provenance: {
            kind: 'transcript',
            sourceRef: 'msteams:transcript:77',
            conversationId: 'sample',
            conversationTitle: 'Launch crew',
            chatType: 'group',
            messageId: null,
            transcriptId: 77,
            attachmentId: null
          }
        })
      )
  )
}

type SearchCase = 'mixed' | 'keyword-only' | 'too-short' | 'none'

/** 搜索结果：关键词、按意思、邮件附件三种都有；或者没开语义检索、字太少、没有结果。 */
export async function withSearch(page: Page, kind: SearchCase): Promise<void> {
  const origin = new URL(APP_URL).origin
  await page.route(
    (url) => url.origin === origin && url.pathname === '/api/library/search',
    (route) => {
      const url = new URL(route.request().url())
      const hit = (id: number, lane: 'fts' | 'vec' | 'both', snippet: string | null) => ({
        ...FILES.get(id)!,
        snippet,
        rank: 1,
        match: snippet === null ? 'filename' : 'content',
        lane
      })
      const fts = url.searchParams.get('mode') === 'fts'
      const files = [
        hit(9001, 'both', 'A [release] goes out on Thursday. Read the whole page once.'),
        hit(9002, 'fts', null),
        hit(9005, 'fts', null),
        ...(fts || kind === 'keyword-only'
          ? []
          : [hit(9015, 'vec', 'The basic plan stays at the same price.')])
      ]
      const attachment = {
        ...row({
          id: 9090,
          filename: 'launch-outline.pdf',
          parent_path: 'mail-attachments/2026-03'
        }),
        id: null,
        is_projection: true,
        attachment_id: 1,
        internal_id: 1,
        source: 'mail',
        mtime: null,
        date_received: '2026-03-17 09:20:00',
        source_label: 'Q2 launch checklist · Ada Lin',
        snippet: 'Outline of the [release]',
        rank: 1,
        match: 'content',
        lane: 'fts'
      }
      const empty = kind === 'none' || kind === 'too-short'
      const data = {
        query: url.searchParams.get('q') ?? '',
        mode: kind === 'too-short' ? 'too_short' : 'trigram',
        search_mode: fts || kind === 'keyword-only' ? 'fts' : 'hybrid',
        semantic: { available: kind !== 'keyword-only', model: null, chunks: 0 },
        hits: empty ? [] : [...files, attachment],
        has_more: false,
        files_has_more: false,
        attachments_has_more: false,
        warnings: kind === 'too-short' ? ['cjk_too_short:约'] : []
      } as unknown as LibrarySearchResponse
      return route.fulfill(fulfil(data))
    }
  )
}

/** 打开页面前停在某个文件夹、选好视图。 */
export async function startIn(
  page: Page,
  folder: string,
  view: 'grid' | 'list' = 'list'
): Promise<void> {
  await page.addInitScript(
    ([path, mode]) => {
      if (localStorage.getItem('mailagent.library.tree.v1') !== null) return
      localStorage.setItem(
        'mailagent.library.tree.v1',
        JSON.stringify({
          expanded: [
            'mail-attachments',
            'chat-attachments',
            'agent-docs',
            'my-docs',
            '__mounts__',
            path
          ],
          selectedPath: path,
          view: mode,
          sortKey: 'date',
          sortDir: 'desc',
          lastKeepFolder: null
        })
      )
    },
    [folder, view]
  )
}

/** 有没保存的修改；`stale` 是照着旧版本改的，打开就是「两边都改了」。 */
export async function withDraft(page: Page, stale = false): Promise<void> {
  await page.addInitScript(
    ([body, hash]) => {
      localStorage.setItem(
        'mailagent.library.draft.v1.9001',
        JSON.stringify({ text: body, note: 'Reworded the intro', baseHash: hash })
      )
    },
    [
      MD_BODY.replace('A release goes out on **Thursday**.', 'We ship on **Thursday**.'),
      stale ? 'hash-older' : 'hash-9001'
    ]
  )
}
