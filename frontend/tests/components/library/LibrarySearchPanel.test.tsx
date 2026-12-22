// @vitest-environment happy-dom
//
// 资料库页内的全库搜索面（task 09-03 P2-L7 后半；design §9.1，mockup B3 / E1）。
// 四条判据，前两条是这条 lane 最容易做错的地方：
//
//   ① 🔴 **中文 1 字 = 出提示、不出结果**（服务端 `warnings: ['cjk_too_short:X']` + 零命中）。
//      渲染成「没有匹配的文件」= 把「这次根本没查」说成「查了没有」—— 用户会以为库里真没有。
//   ② 🔴 snippet 的命中标记是**字面 `[` / `]`**（`src/library/repository.py::search` 的
//      `snippet(…, '[', ']', …)`），不是 `<mark>` ⇒ 切段按 React 节点渲，**正文一个字符都不进
//      innerHTML**。断法：喂一段长得像 HTML 的正文，`<b>` 必须还是字面文本、不能变成元素
//      （断 innerHTML 里有没有 `[` 是无效断言 —— Tailwind 的 `rounded-[2px]` 自己就带方括号）。
//   ③ 语义腿没就绪（`semantic.available === false`）要明示「纯关键词」—— 它**不在 warnings 里**
//      （服务端有意为之），UI 不自己渲就永远没人知道。
//   ④ 2 字走 LIKE：有结果、但服务端 `rank` 为 null（按 mtime 排）——照样出行，不显示相关度。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api } = vi.hoisted(() => ({ api: { search: vi.fn() } }))

vi.mock('@shared/api/library', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLibraryApi: () => api
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  resolveApiBaseUrl: () => 'http://127.0.0.1:8200/api'
}))

import i18n from '@shared/i18n'
import {
  LibrarySearchBar,
  LibrarySearchResults
} from '@shared/components/library/LibrarySearchPanel'
import type { LibrarySearchHit, LibrarySearchResponse } from '@shared/api/types/library'

await i18n.changeLanguage('en-US')

function hit(over: Partial<LibrarySearchHit> = {}): LibrarySearchHit {
  return {
    id: 12,
    mount_id: 0,
    rel_path: 'plans/定价.md',
    path: 'my-docs/plans/定价.md',
    parent_path: 'my-docs/plans',
    filename: '定价.md',
    kind: 'markdown',
    mime: 'text/markdown',
    size_bytes: 900,
    mtime: 1_756_000_000,
    content_hash: 'h',
    source: 'user',
    source_ref: null,
    created_by: 'user',
    status: 'present',
    text_status: 'extracted',
    created_at: 1_755_000_000,
    updated_at: 1_756_000_000,
    snippet: '本季度[客单价]继续上行',
    rank: -1.2,
    match: 'text',
    lane: 'fts',
    ...over
  }
}

function response(over: Partial<LibrarySearchResponse> = {}): LibrarySearchResponse {
  return {
    query: '客单价',
    mode: 'trigram',
    search_mode: 'hybrid',
    semantic: { available: true, model: 'qwen3-embed', chunks: 120 },
    hits: [hit()],
    warnings: [],
    ...over
  }
}

const onSelect = vi.fn()
const onOpenInNewTab = vi.fn()

function renderWith(query: string): { qc: QueryClient; rerender(next: string): void } {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const ui = (q: string) => (
    <QueryClientProvider client={qc}>
      <LibrarySearchResults query={q} onSelectFile={onSelect} onOpenInNewTab={onOpenInNewTab} />
    </QueryClientProvider>
  )
  const { rerender } = render(ui(query))
  return { qc, rerender: (next) => rerender(ui(next)) }
}

const renderResults = (query: string): QueryClient => renderWith(query).qc

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  api.search.mockResolvedValue(response())
})

afterEach(() => {
  cleanup()
})

describe('P2-L7 资料库页内搜索', () => {
  test('≥3 字：出行 + snippet 命中标记切成 <mark>，正文不进 innerHTML', async () => {
    renderResults('客单价')
    const row = await screen.findByTestId('library-search-row')
    expect(row.textContent).toContain('定价.md')
    expect(row.textContent).toContain('My docs / plans')

    const snippet = screen.getByTestId('library-search-snippet')
    // 命中段是真的 <mark> 节点……
    expect(snippet.querySelector('mark')?.textContent).toBe('客单价')
    // ……而字面括号一个都不该漏到正文里（漏了 = 没切段，直接把服务端串塞进去了）。
    expect(snippet.textContent).toBe('本季度客单价继续上行')
  })

  test('🔴 snippet 正文永不进 innerHTML：像 HTML 的正文按字面渲染', async () => {
    api.search.mockResolvedValue(response({ hits: [hit({ snippet: '<b>加粗</b> 与 [命中]' })] }))
    renderResults('加粗')
    const snippet = await screen.findByTestId('library-search-snippet')
    // 走了 dangerouslySetInnerHTML 这里就会多出一个真的 <b> 元素。
    expect(snippet.querySelector('b')).toBeNull()
    expect(snippet.textContent).toBe('<b>加粗</b> 与 命中')
    expect(snippet.querySelector('mark')?.textContent).toBe('命中')
  })

  test('🔴 中文 1 字：出提示、不出结果，且不能说成「没有匹配的文件」', async () => {
    api.search.mockResolvedValue(
      response({ query: '价', mode: 'too_short', hits: [], warnings: ['cjk_too_short:价'] })
    )
    renderResults('价')
    await waitFor(() => expect(screen.getByText(i18n.t('library.search.tooShort'))).toBeTruthy())
    expect(screen.queryByTestId('library-search-row')).toBeNull()
    expect(screen.queryByTestId('library-search-empty')).toBeNull()
  })

  test('真的零命中（没有 warning）才给空态', async () => {
    api.search.mockResolvedValue(response({ query: 'zzz', mode: 'porter', hits: [], warnings: [] }))
    renderResults('zzz')
    await waitFor(() => expect(screen.getByTestId('library-search-empty')).toBeTruthy())
    // 这里连邮件附件一起找过，空态要说出来；⌘K 等别处的同一句不带附件，不能这么说。
    expect(screen.getByText(i18n.t('library.search.emptyHintWithAttachments'))).toBeTruthy()
    expect(i18n.t('library.search.emptyHint')).not.toMatch(/attachment/i)
  })

  test('🔴 语义腿没就绪要明示「纯关键词」（它不在 warnings 里）', async () => {
    api.search.mockResolvedValue(
      response({
        search_mode: 'fts',
        semantic: { available: false, model: null, chunks: 0 }
      })
    )
    renderResults('客单价')
    await waitFor(() => expect(screen.getByText(i18n.t('library.search.noSemantic'))).toBeTruthy())
  })

  test('语义没开：说明附在数量后面，不顶掉数量', async () => {
    api.search.mockResolvedValue(
      response({ search_mode: 'fts', semantic: { available: false, model: null, chunks: 0 } })
    )
    renderResults('客单价')
    const status = await screen.findByRole('status')
    await waitFor(() =>
      expect(status.textContent).toContain(i18n.t('library.search.resultCount', { n: 1 }))
    )
    expect(status.textContent).toContain(i18n.t('library.search.noSemantic'))
  })

  test('语义没开的说明可以「不再提示」，记住之后再搜也不出现', async () => {
    api.search.mockResolvedValue(
      response({ search_mode: 'fts', semantic: { available: false, model: null, chunks: 0 } })
    )
    renderResults('客单价')
    fireEvent.click(
      await screen.findByRole('button', { name: i18n.t('library.search.hideSemanticNote') })
    )
    expect(screen.queryByText(i18n.t('library.search.noSemantic'))).toBeNull()
    cleanup()
    renderResults('毛利')
    const status = await screen.findByRole('status')
    await waitFor(() =>
      expect(status.textContent).toContain(i18n.t('library.search.resultCount', { n: 1 }))
    )
    expect(screen.queryByText(i18n.t('library.search.noSemantic'))).toBeNull()
  })

  test('只有纯语义命中挂「按意思匹配」，关键词命中不挂标记', async () => {
    api.search.mockResolvedValue(
      response({
        hits: [
          hit({ id: 1, path: 'my-docs/a.md', filename: 'a.md', lane: 'fts' }),
          hit({ id: 2, path: 'my-docs/b.md', filename: 'b.md', lane: 'both' }),
          hit({ id: 3, path: 'my-docs/c.md', filename: 'c.md', lane: 'vec' })
        ]
      })
    )
    renderResults('客单价')
    const rows = await screen.findAllByTestId('library-search-row')
    const tag = i18n.t('library.search.matchVec')
    expect(rows.map((r) => r.textContent?.includes(tag))).toEqual([false, false, true])
  })

  test('结果被截断：状态行写「显示前 N 个」，底部给「显示更多」，点了多要一页', async () => {
    api.search.mockResolvedValue(response({ has_more: true, files_has_more: true }))
    renderResults('客单价')
    const status = await screen.findByRole('status')
    await waitFor(() =>
      expect(status.textContent).toContain(i18n.t('library.search.resultCountPartial', { n: 1 }))
    )
    fireEvent.click(screen.getByRole('button', { name: i18n.t('listCoverage.showMore') }))
    await waitFor(() =>
      expect(api.search).toHaveBeenLastCalledWith('客单价', 60, 'hybrid', expect.anything(), {
        includeAttachments: true
      })
    )
  })

  test('邮件附件多于 3 个：先露 3 个，其余点开', async () => {
    const attachment = (n: number): LibrarySearchHit =>
      hit({
        id: null,
        attachment_id: n,
        is_projection: true,
        filename: `附件${n}.pdf`,
        path: `mail-attachments/附件${n}.pdf`,
        parent_path: 'mail-attachments',
        snippet: ''
      })
    api.search.mockResolvedValue(response({ hits: [hit(), ...[1, 2, 3, 4, 5].map(attachment)] }))
    renderResults('附件')
    expect(await screen.findAllByTestId('library-search-row')).toHaveLength(4)
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('library.search.moreAttachments', { n: 2 }) })
    )
    expect(screen.getAllByTestId('library-search-row')).toHaveLength(6)
  })

  test('展开过的附件小节，换了搜索词又只先露 3 个', async () => {
    const attachment = (n: number): LibrarySearchHit =>
      hit({
        id: null,
        attachment_id: n,
        is_projection: true,
        filename: `附件${n}.pdf`,
        path: `mail-attachments/附件${n}.pdf`,
        parent_path: 'mail-attachments',
        snippet: ''
      })
    api.search.mockResolvedValue(response({ hits: [hit(), ...[1, 2, 3, 4, 5].map(attachment)] }))
    const { rerender } = renderWith('附件')
    await screen.findAllByTestId('library-search-row')
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('library.search.moreAttachments', { n: 2 }) })
    )
    expect(screen.getAllByTestId('library-search-row')).toHaveLength(6)
    rerender('报价附件')
    await waitFor(() =>
      expect(api.search).toHaveBeenLastCalledWith('报价附件', 30, 'hybrid', expect.anything(), {
        includeAttachments: true
      })
    )
    await waitFor(() => expect(screen.getAllByTestId('library-search-row')).toHaveLength(4))
    expect(
      screen.getByRole('button', { name: i18n.t('library.search.moreAttachments', { n: 2 }) })
    ).toBeTruthy()
  })

  test('语义就绪时不挂那句提示', async () => {
    renderResults('客单价')
    await screen.findByTestId('library-search-row')
    expect(screen.queryByText(i18n.t('library.search.noSemantic'))).toBeNull()
  })

  test('2 字走 LIKE：rank 为 null 照样出行，不显示相关度', async () => {
    api.search.mockResolvedValue(
      response({
        query: '定价',
        mode: 'like',
        hits: [hit({ rank: null, snippet: '本季度定价方案' })]
      })
    )
    renderResults('定价')
    const row = await screen.findByTestId('library-search-row')
    expect(row.textContent).toContain('定价.md')
    expect(screen.getByTestId('library-search-snippet').textContent).toBe('本季度定价方案')
  })

  test('点一行 = 交给调用方去打开那个文件', async () => {
    renderResults('客单价')
    fireEvent.click(await screen.findByTestId('library-search-row'))
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 12 }))
  })

  test('搜索框：输入即受控回调；有内容时给清除按钮', () => {
    const onChange = vi.fn()
    const { rerender } = render(<LibrarySearchBar value="" onChange={onChange} />)
    fireEvent.change(screen.getByTestId('library-search-input'), { target: { value: '客单价' } })
    expect(onChange).toHaveBeenCalledWith('客单价')
    expect(screen.queryByTestId('library-search-clear')).toBeNull()

    rerender(<LibrarySearchBar value="客单价" onChange={onChange} />)
    fireEvent.click(screen.getByTestId('library-search-clear'))
    expect(onChange).toHaveBeenLastCalledWith('')
  })

  test('IME 组合输入期间不触发搜索回调，compositionEnd 后一次性提交', () => {
    const onChange = vi.fn()
    render(<LibrarySearchBar value="" onChange={onChange} />)
    const input = screen.getByTestId('library-search-input')
    fireEvent.compositionStart(input)
    fireEvent.change(input, { target: { value: 'he' } })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.compositionEnd(input, { target: { value: '合同' } })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('合同')
  })

  test('邮件附件也在结果里：带「邮件附件」标记、显示来源邮件，点开按附件编号', async () => {
    api.search.mockResolvedValue(
      response({
        hits: [
          hit(),
          hit({
            id: null,
            attachment_id: 7,
            is_projection: true,
            filename: '报价单.pdf',
            path: 'mail-attachments/2026-07/报价单.pdf',
            parent_path: 'mail-attachments/2026-07',
            source_label: 'Q3 报价 · Alice',
            snippet: '',
            match: 'filename'
          })
        ]
      })
    )
    renderResults('报价单')
    const rows = await screen.findAllByTestId('library-search-row')
    expect(rows).toHaveLength(2)
    expect(api.search).toHaveBeenCalledWith(
      '报价单',
      expect.any(Number),
      'fts',
      expect.anything(),
      {
        includeAttachments: true
      }
    )
    // 附件单独一节放在最上面，不沉到库内文件后面。
    expect(rows[0].textContent).toContain(i18n.t('library.search.fromMailAttachment'))
    expect(rows[0].textContent).toContain('Q3 报价 · Alice')
    expect(rows[0].getAttribute('data-file-key')).toBe('a:7')
    expect(rows[1].textContent).not.toContain(i18n.t('library.search.fromMailAttachment'))
    expect(
      screen.getByRole('region', { name: i18n.t('library.search.attachmentsSection') })
    ).toBeTruthy()
    fireEvent.click(rows[0])
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: null, attachment_id: 7 }))
  })

  test('🔴 第一次搜索就失败：说没成功并给重试，不停在骨架屏', async () => {
    api.search.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:8200'))
    renderResults('客单价')
    const retry = await screen.findByRole('button', { name: i18n.t('common.reload') })
    expect(screen.getByText(i18n.t('library.search.failed'))).toBeTruthy()
    // 原始报错不进正文。
    expect(screen.queryByText(/ECONNREFUSED/)).toBeNull()

    fireEvent.click(retry)
    expect(await screen.findByTestId('library-search-row')).toBeTruthy()
  })

  test('已有结果、重新拉取失败：列表还在，上方说明并可重试', async () => {
    api.search.mockImplementation(async (_q: string, _l: number, mode?: string) =>
      response({
        search_mode: mode === 'fts' ? 'fts' : 'hybrid',
        semantic: { available: false, model: null, chunks: 0 }
      })
    )
    const qc = renderResults('客单价')
    await screen.findByTestId('library-search-row')
    api.search.mockRejectedValue(new Error('down'))
    await act(() => qc.invalidateQueries({ queryKey: ['library', 'search'] }))
    expect(await screen.findByRole('button', { name: i18n.t('common.reload') })).toBeTruthy()
    expect(screen.getByTestId('library-search-row')).toBeTruthy()
  })

  test('换了词、新结果没到：旧结果变淡并标 aria-busy', async () => {
    const { rerender } = renderWith('客单价')
    await screen.findByTestId('library-search-row')
    api.search.mockReturnValue(new Promise(() => undefined))
    rerender('客单')
    await waitFor(() =>
      expect(screen.getByTestId('library-search-list').getAttribute('aria-busy')).toBe('true')
    )
  })

  test('🔴 语义结果排得更靠前也只追加在后面：已显示的顺序不动', async () => {
    api.search.mockImplementation(async (_q: string, _limit: number, mode?: string) =>
      mode === 'fts'
        ? response({
            hits: [
              hit({ id: 1, path: 'a.md', filename: 'a.md' }),
              hit({ id: 2, path: 'b.md', filename: 'b.md' })
            ]
          })
        : response({
            hits: [
              hit({ id: 9, path: 'sem.md', filename: 'sem.md', lane: 'vec' }),
              hit({ id: 2, path: 'b.md', filename: 'b.md', lane: 'both' })
            ]
          })
    )
    renderResults('客单价')
    await waitFor(() => expect(screen.getAllByTestId('library-search-row')).toHaveLength(3))
    const rows = screen.getAllByTestId('library-search-row')
    expect(rows.map((r) => /(a|b|sem)\.md/.exec(r.textContent ?? '')?.[0])).toEqual([
      'a.md',
      'b.md',
      'sem.md'
    ])
    expect(rows[2].textContent).toContain(i18n.t('library.search.matchVec'))
  })

  test('搜索框：Esc 清空并失焦，↓ 进入结果；选词中的按键归输入法', () => {
    const onChange = vi.fn()
    const onEnterResults = vi.fn()
    render(<LibrarySearchBar value="客单价" onChange={onChange} onEnterResults={onEnterResults} />)
    const input = screen.getByTestId('library-search-input')
    input.focus()
    fireEvent.keyDown(input, { key: 'ArrowDown', isComposing: true })
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
    expect(onEnterResults).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(onEnterResults).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onChange).toHaveBeenLastCalledWith('')
    expect(document.activeElement).not.toBe(input)
  })

  test('渐进检索：Stage 1 先出 FTS 结果并展示语义补充提示，Stage 2 到来后合入 vec 命中', async () => {
    let resolveHybrid!: (v: LibrarySearchResponse) => void
    const hybridPromise = new Promise<LibrarySearchResponse>((resolve) => {
      resolveHybrid = resolve
    })
    api.search.mockImplementation(async (_q: string, _limit: number, mode?: string) => {
      if (mode === 'fts') {
        return response({
          search_mode: 'fts',
          semantic: { available: true, model: 'qwen3-embed', chunks: 120 },
          hits: [hit({ id: 12, filename: '定价.md', path: 'my-docs/plans/定价.md' })]
        })
      }
      return hybridPromise
    })

    renderResults('客单价')
    await screen.findByText('定价.md')
    expect(await screen.findByTestId('library-search-enhancing')).toBeTruthy()

    resolveHybrid(
      response({
        search_mode: 'hybrid',
        hits: [
          hit({ id: 12, filename: '定价.md', path: 'my-docs/plans/定价.md', lane: 'both' }),
          hit({ id: 99, filename: '语义命中.md', path: 'my-docs/plans/语义命中.md', lane: 'vec' })
        ]
      })
    )
    await screen.findByText('语义命中.md')
    await waitFor(() => expect(screen.queryByTestId('library-search-enhancing')).toBeNull())
  })
})
