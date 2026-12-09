import { describe, expect, test } from 'vitest'

import { parsePartialArgsObject } from '@shared/assistant/inspector/deriveWorkspaceBase'
import { deriveSessionWorkspace } from '@shared/assistant/inspector/deriveSessionWorkspace'

describe('parsePartialArgsObject', () => {
  test('decodes truncated JSON mid-html string with escapes and trailing incomplete escape', () => {
    const partialWithTrailingSlash =
      '{"slug":"demo","title":"Live Dash","html":"<div class=\\"card\\">\\n\\u003cspan>Hello\\\\'
    expect(parsePartialArgsObject(undefined, partialWithTrailingSlash)).toEqual({
      slug: 'demo',
      title: 'Live Dash',
      html: '<div class="card">\n<span>Hello\\'
    })

    const danglingSingleBackslash = '{"slug":"demo","html":"<h1>Hi\\'
    expect(parsePartialArgsObject(undefined, danglingSingleBackslash)).toEqual({
      slug: 'demo',
      html: '<h1>Hi'
    })

    const danglingUnicodeEscape = '{"slug":"demo","html":"<h1>Hi\\u00'
    expect(parsePartialArgsObject(undefined, danglingUnicodeEscape)).toEqual({
      slug: 'demo',
      html: '<h1>Hi'
    })
  })

  test('decodes truncated JSON mid-content for file_write and library_write', () => {
    const partialFile =
      '{"path":"notes/q4-summary.md","change_note":"Streaming draft","content":"# Q4\\n- Item 1\\n- It'
    expect(parsePartialArgsObject(undefined, partialFile)).toEqual({
      path: 'notes/q4-summary.md',
      change_note: 'Streaming draft',
      content: '# Q4\n- Item 1\n- It'
    })
  })

  test('ignores nested objects and arrays when scanning top-level artifact keys', () => {
    const nested =
      '{"meta":{"title":"Nested Title","html":"<b>wrong</b>","tricky":"} \\" {","arr":[{"content":"nope"}]},"count":42,"ok":true,"slug":"outer","title":"Outer Title","html":"<h1>Real'
    expect(parsePartialArgsObject(undefined, nested)).toEqual({
      slug: 'outer',
      title: 'Outer Title',
      html: '<h1>Real'
    })

    const onlyNestedRecognized = '{"meta":{"title":"Nested Only","html":"<b>ignore</b>"'
    expect(parsePartialArgsObject(undefined, onlyNestedRecognized)).toBeNull()
  })

  test('delegates cleanly to complete valid JSON and handles empty placeholder args object', () => {
    expect(
      parsePartialArgsObject(
        { slug: 'done', title: 'Done', html: '<p>ok</p>', extra: 123 },
        '{"slug":"done"}'
      )
    ).toEqual({
      slug: 'done',
      title: 'Done',
      html: '<p>ok</p>',
      extra: 123
    })

    expect(
      parsePartialArgsObject(undefined, '{"slug":"valid","html":"<p>ok</p>","count":2}')
    ).toEqual({
      slug: 'valid',
      html: '<p>ok</p>',
      count: 2
    })

    expect(
      parsePartialArgsObject({}, '{"slug":"live","title":"Streaming","html":"<h1>Start')
    ).toEqual({
      slug: 'live',
      title: 'Streaming',
      html: '<h1>Start'
    })
  })

  test('returns null on garbage, non-object JSON, or partial objects with zero recognized keys', () => {
    expect(parsePartialArgsObject(undefined, '')).toBeNull()
    expect(parsePartialArgsObject(undefined, 'not json at all')).toBeNull()
    expect(parsePartialArgsObject(undefined, '["a","b"')).toBeNull()
    expect(parsePartialArgsObject(undefined, '{"unknown_key":"some value')).toBeNull()
    expect(parsePartialArgsObject(null, 12345)).toBeNull()
  })
})

describe('deriveSessionWorkspace — live partial-JSON streaming artifacts', () => {
  test('surfaces a live html artifact from an in-progress artifact_write with partial argsText', () => {
    const snap = deriveSessionWorkspace({
      messages: [
        {
          role: 'assistant',
          content: [
            {
              type: 'tool-call',
              toolCallId: 'aw-stream-1',
              toolName: 'artifact_write',
              args: undefined,
              argsText: '{"slug":"demo","title":"Live Dash","html":"<h1>Hel'
            }
          ]
        }
      ]
    })

    expect(snap.artifacts).toHaveLength(1)
    expect(snap.artifacts[0]).toMatchObject({
      id: 'artifact:demo',
      kind: 'html',
      slug: 'demo',
      title: 'Live Dash',
      content: '<h1>Hel',
      isHtml: true,
      isMarkdown: false
    })
  })

  test('surfaces live artifacts for streaming library_write, file_write, and email_draft_reply', () => {
    const snap = deriveSessionWorkspace({
      messages: [
        {
          role: 'assistant',
          content: [
            {
              type: 'tool-call',
              toolCallId: 'lw-stream-1',
              toolName: 'library_write',
              args: {},
              argsText: '{"path":"notes/live.md","content":"# Live Notes\\nStreaming'
            },
            {
              type: 'tool-call',
              toolCallId: 'fw-stream-1',
              toolName: 'file_write',
              args: undefined,
              argsText: '{"path":"reports/board.html","content":"<main>Live'
            },
            {
              type: 'tool-call',
              toolCallId: 'dr-stream-1',
              toolName: 'email_draft_reply',
              args: undefined,
              argsText:
                '{"subject":"Re: Launch","to":"team@example.com","body_markdown":"Hi team,\\nRolling out'
            }
          ]
        }
      ]
    })

    const htmlArt = snap.artifacts.find((a) => a.kind === 'html')
    expect(htmlArt).toMatchObject({
      title: 'board.html',
      virtualPath: 'reports/board.html',
      content: '<main>Live',
      isHtml: true
    })

    const libArt = snap.artifacts.find((a) => a.kind === 'library')
    expect(libArt).toMatchObject({
      title: 'live.md',
      virtualPath: 'notes/live.md',
      content: '# Live Notes\nStreaming',
      isMarkdown: true
    })

    const draftArt = snap.artifacts.find((a) => a.kind === 'draft')
    expect(draftArt).toMatchObject({
      title: 'Re: Launch',
      to: 'team@example.com',
      content: 'Hi team,\nRolling out'
    })
  })
})
