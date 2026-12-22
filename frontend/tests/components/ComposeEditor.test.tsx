// @vitest-environment happy-dom
//
// Compose 编辑器（epic T2）— classic 分组工具栏命令接线 + slash 菜单项过滤 +
// @mention 数据源/选中回调。真实 TipTap Editor（buildComposeExtensions 装配）
// 驱动，不 mock 编辑器内核；mention 数据源注入 stub（不打真实 IPC/HTTP）。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'

// toastError 换 vi.fn — 内联图片超限路径断言用；其余导出保持原实现。
vi.mock('@shared/state/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/toast')>()),
  toastError: vi.fn()
}))
import { useEditor, type Editor, type Extensions } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import {
  TextStyle,
  Color,
  FontFamily,
  FontSize,
  BackgroundColor
} from '@tiptap/extension-text-style'
import Image from '@tiptap/extension-image'

import i18n from '@shared/i18n'
import { toastError } from '@shared/state/toast'
import type { ContactSuggestion } from '@shared/api/types'
import {
  COMPOSE_FONT_SIZE_DEFAULT_PX,
  ComposeEditor,
  ComposeFormatToolbar
} from '../../src/shared/components/email/compose/ComposeEditor'
import {
  COMPOSE_INLINE_IMAGE_DROP_FLAG,
  COMPOSE_INLINE_IMAGE_PLUGIN_KEY,
  MAX_INLINE_IMAGE_BYTES,
  SLASH_ITEMS,
  buildComposeExtensions,
  createMentionSuggestion,
  filterSlashItems,
  parseTsvTable,
  type ComposeExtensionsOptions
} from '../../src/shared/components/email/compose/editor-extensions'
import {
  COMPOSE_HIGHLIGHT_ATTR,
  serializeEmailComposerHtml,
  stripComposeLineHeightWrapper
} from '../../src/shared/lib/emailComposerHtml'
import {
  MentionMenu,
  type SuggestMenuHandle
} from '../../src/shared/components/email/compose/editor-suggest'

await i18n.changeLanguage('zh-CN')

const CONTACTS: ContactSuggestion[] = [
  { email: 'alice@acme.test', name: 'Alice Chen', score: 9 },
  { email: 'bob@acme.test', name: 'Bob Li', score: 8 },
  { email: 'noname@acme.test', score: 1 }
]

const stubFetch = (): ((q: string) => Promise<ContactSuggestion[]>) => vi.fn(async () => CONTACTS)

function Harness({
  onEditor,
  options,
  extensions,
  content = '<p>hello world</p>'
}: {
  onEditor: (e: Editor) => void
  options?: ComposeExtensionsOptions
  /** 传入 = 用旧 ComposePanel 装配（兼容回退路径测试）。 */
  extensions?: Extensions
  content?: string
}): React.ReactElement | null {
  const editor = useEditor({
    extensions: extensions ?? buildComposeExtensions({ fetchContacts: stubFetch(), ...options }),
    content,
    immediatelyRender: true
  })
  useEffect(() => {
    if (editor) onEditor(editor)
  }, [editor, onEditor])
  if (!editor) return null
  return (
    <>
      <ComposeFormatToolbar editor={editor} />
      <ComposeEditor editor={editor} />
    </>
  )
}

function renderEditor(opts?: {
  options?: ComposeExtensionsOptions
  extensions?: Extensions
  content?: string
}): Editor {
  let editor: Editor | null = null
  render(
    <Harness
      options={opts?.options}
      extensions={opts?.extensions}
      content={opts?.content}
      onEditor={(e) => {
        editor = e
      }}
    />
  )
  if (!editor) throw new Error('editor not initialized')
  return editor
}

/** ComposePanel 现行（未切工厂前）的旧装配 — 高亮回退路径用。 */
function legacyPanelExtensions(): Extensions {
  return [
    StarterKit.configure({ link: { openOnClick: false } }),
    TextStyle,
    Color,
    FontFamily,
    FontSize,
    BackgroundColor,
    Image.configure({ inline: true, allowBase64: true })
  ]
}

/** 手动 resolve 的 deferred promise — mention 异步守卫的生命周期测试用。 */
function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ComposeFormatToolbar — 命令接线（新装配）', () => {
  test('B/I/U/S 按钮 toggle 对应 mark', () => {
    const editor = renderEditor()
    act(() => {
      editor.commands.selectAll()
    })
    for (const [label, mark] of [
      ['加粗', 'bold'],
      ['斜体', 'italic'],
      ['下划线', 'underline'],
      ['删除线', 'strike']
    ] as const) {
      fireEvent.click(screen.getByLabelText(label))
      expect(editor.isActive(mark)).toBe(true)
    }
  })

  test('正文/标题下拉切换 heading level', async () => {
    const editor = renderEditor()
    act(() => {
      editor.commands.selectAll()
    })
    fireEvent.click(screen.getByLabelText('标题格式'))
    fireEvent.click(await screen.findByRole('option', { name: '标题 1' }))
    // 断言按文档状态（setNode 后选区落尾部空段, isActive 读的是光标处）。
    expect(editor.getHTML()).toContain('<h1>hello world</h1>')
  })

  // radix Popover 在 happy-dom 下同一测试内二次打开会立刻卸载内容（真机 Chromium
  // 无此问题）→ 「切回正文」拆独立测试：前置态直接命令铺设，UI 只做一次交互。
  test('正文/标题下拉：标题切回正文', async () => {
    const editor = renderEditor({ content: '<h1>hello world</h1>' })
    act(() => {
      editor.commands.selectAll()
    })
    fireEvent.click(screen.getByLabelText('标题格式'))
    fireEvent.click(await screen.findByRole('option', { name: '正文' }))
    expect(editor.getHTML()).not.toContain('<h1')
    expect(editor.getHTML()).toContain('hello world')
  })

  test('字号下拉写 textStyle fontSize（12-30px 档位）', async () => {
    const editor = renderEditor()
    act(() => {
      editor.commands.selectAll()
    })
    fireEvent.click(screen.getByLabelText('字号'))
    fireEvent.click(await screen.findByRole('option', { name: '18' }))
    expect(editor.getAttributes('textStyle').fontSize).toBe('18px')
  })

  test('文字颜色 swatch 应用 setColor + 清除档还原', async () => {
    const editor = renderEditor()
    act(() => {
      editor.commands.selectAll()
    })
    fireEvent.click(screen.getByLabelText('字体颜色'))
    fireEvent.click(await screen.findByRole('button', { name: '#4DA6F0' }))
    // 断言按文档状态（swatch 应用后选区可能落到空段, getAttributes 读光标处）。
    expect(editor.getHTML()).toContain('#4DA6F0')
  })

  // 同 heading：happy-dom 下 radix Popover 二次打开即卸载 → 清除档拆独立测试。
  test('文字颜色 swatch：清除档还原默认色', async () => {
    const editor = renderEditor()
    act(() => {
      editor.chain().selectAll().setColor('#4DA6F0').run()
    })
    expect(editor.getHTML()).toContain('#4DA6F0')
    act(() => {
      editor.commands.selectAll()
    })
    fireEvent.click(screen.getByLabelText('字体颜色'))
    fireEvent.click(await screen.findByLabelText('默认'))
    expect(editor.getHTML()).not.toContain('#4DA6F0')
  })

  test('高亮 swatch（新装配）走 Highlight multicolor mark', async () => {
    const editor = renderEditor()
    act(() => {
      editor.commands.selectAll()
    })
    fireEvent.click(screen.getByLabelText('高亮'))
    fireEvent.click(await screen.findByRole('button', { name: '#FCE7A2' }))
    expect(editor.isActive('highlight')).toBe(true)
    expect(editor.getAttributes('highlight').color).toBe('#FCE7A2')
  })

  test('高亮 swatch（旧 ComposePanel 装配，无 Highlight 扩展）回退 backgroundColor', async () => {
    const editor = renderEditor({ extensions: legacyPanelExtensions() })
    act(() => {
      editor.commands.selectAll()
    })
    fireEvent.click(screen.getByLabelText('高亮'))
    fireEvent.click(await screen.findByRole('button', { name: '#FCE7A2' }))
    expect(editor.getAttributes('textStyle').backgroundColor).toBe('#FCE7A2')
    expect(editor.isActive('highlight')).toBe(false)
  })

  test('列表/引用块/代码块按钮 toggle 块级节点', () => {
    const editor = renderEditor()
    fireEvent.click(screen.getByLabelText('无序列表'))
    expect(editor.isActive('bulletList')).toBe(true)
    fireEvent.click(screen.getByLabelText('无序列表'))
    fireEvent.click(screen.getByLabelText('有序列表'))
    expect(editor.isActive('orderedList')).toBe(true)
    fireEvent.click(screen.getByLabelText('有序列表'))
    fireEvent.click(screen.getByLabelText('引用块'))
    expect(editor.isActive('blockquote')).toBe(true)
    fireEvent.click(screen.getByLabelText('引用块'))
    fireEvent.click(screen.getByLabelText('代码块'))
    expect(editor.isActive('codeBlock')).toBe(true)
  })

  test('空编辑器切换无序/有序列表时隐藏 placeholder（不与圆点/序号重叠）', () => {
    const editor = renderEditor({ content: '<p></p>' })
    expect(screen.getByText('撰写正文…')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('无序列表'))
    expect(editor.isActive('bulletList')).toBe(true)
    expect(screen.queryByText('撰写正文…')).toBeNull()

    fireEvent.click(screen.getByLabelText('无序列表'))
    expect(screen.getByText('撰写正文…')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('有序列表'))
    expect(editor.isActive('orderedList')).toBe(true)
    expect(screen.queryByText('撰写正文…')).toBeNull()
  })

  test('链接弹框：输入 URL 应用 → link mark 带 href', () => {
    const editor = renderEditor()
    act(() => {
      editor.commands.selectAll()
    })
    fireEvent.click(screen.getByLabelText('链接'))
    const input = screen.getByPlaceholderText('链接地址')
    fireEvent.change(input, { target: { value: 'https://example.test/x' } })
    fireEvent.click(screen.getByLabelText('应用'))
    expect(editor.isActive('link')).toBe(true)
    expect(editor.getAttributes('link').href).toBe('https://example.test/x')
  })

  test('图片弹框：输入 URL 插入 <img>', () => {
    const editor = renderEditor()
    fireEvent.click(screen.getByLabelText('插入图片'))
    const input = screen.getByPlaceholderText('图片地址')
    fireEvent.change(input, { target: { value: 'https://example.test/pic.png' } })
    fireEvent.click(screen.getByLabelText('插入'))
    expect(editor.getHTML()).toContain('<img')
    expect(editor.getHTML()).toContain('https://example.test/pic.png')
  })

  test('分割线按钮插入 <hr>', () => {
    const editor = renderEditor()
    fireEvent.click(screen.getByLabelText('分割线'))
    expect(editor.getHTML()).toContain('<hr')
  })

  test('表格网格插入 → 光标进表后工具栏换成「表格工具」下拉', async () => {
    const editor = renderEditor({ content: '<p></p>' })
    fireEvent.click(screen.getByLabelText('表格'))
    fireEvent.click(await screen.findByRole('button', { name: '2 行 × 2 列' }))
    expect(editor.getHTML().match(/<tr/g)).toHaveLength(2)
    expect(editor.getHTML().match(/<td/g)).toHaveLength(4)
    // 插入网格按钮让位给带文字标签的表格操作菜单（原先是 10 个同图标的裸按钮）。
    expect(screen.queryByLabelText('表格')).toBeNull()
    expect(screen.getByLabelText('表格工具')).toBeTruthy()
  })

  // radix Popover 在 happy-dom 下同一测试内二次打开会立刻卸载内容（见 heading 处注释）
  // → 表格菜单的每个命令拆独立测试，前置表格由 content 直接铺设。
  const TABLE_HTML =
    '<table><tbody><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></tbody></table>'

  test('表格菜单：下方插入行', async () => {
    const editor = renderEditor({ content: TABLE_HTML })
    fireEvent.click(screen.getByLabelText('表格工具'))
    fireEvent.click(await screen.findByLabelText('下方插入行'))
    expect(editor.getHTML().match(/<tr/g)).toHaveLength(3)
  })

  test('表格菜单：切换标题行', async () => {
    const editor = renderEditor({ content: TABLE_HTML })
    fireEvent.click(screen.getByLabelText('表格工具'))
    fireEvent.click(await screen.findByLabelText('切换标题行'))
    expect(editor.getHTML()).toContain('<th')
  })

  test('表格菜单：删除表格', async () => {
    const editor = renderEditor({ content: TABLE_HTML })
    fireEvent.click(screen.getByLabelText('表格工具'))
    fireEvent.click(await screen.findByLabelText('删除表格'))
    expect(editor.getHTML()).not.toContain('<table')
  })

  test('表格菜单：合并单元格在单格选区下禁用（不可点）', async () => {
    renderEditor({ content: TABLE_HTML })
    fireEvent.click(screen.getByLabelText('表格工具'))
    expect(await screen.findByLabelText('合并单元格')).toHaveProperty('disabled', true)
  })

  test('TableKit 保留标准 table 的 colspan/rowspan', () => {
    const editor = renderEditor({
      content:
        '<table><tbody><tr><td colspan="2">A</td></tr><tr><td rowspan="2">B</td><td>C</td></tr><tr><td>D</td></tr></tbody></table>'
    })
    expect(editor.getHTML()).toContain('<table')
    expect(editor.getHTML()).toContain('colspan="2"')
    expect(editor.getHTML()).toContain('rowspan="2"')
  })

  test('@ 按钮：词尾插入补空格触发（" @"）', () => {
    const editor = renderEditor()
    act(() => {
      editor.commands.focus('end')
    })
    fireEvent.click(screen.getByLabelText('提及联系人（@），并加到收件人'))
    expect(editor.getText()).toContain('hello world @')
  })

  test('撤销/重做：初始禁用 → 有编辑后可撤销', () => {
    const editor = renderEditor()
    expect(screen.getByLabelText('撤销')).toHaveProperty('disabled', true)
    act(() => {
      editor.commands.selectAll()
    })
    fireEvent.click(screen.getByLabelText('加粗'))
    expect(editor.isActive('bold')).toBe(true)
    expect(screen.getByLabelText('撤销')).toHaveProperty('disabled', false)
    fireEvent.click(screen.getByLabelText('撤销'))
    expect(editor.isActive('bold')).toBe(false)
  })
})

describe('工具栏下拉：当前值可辨识', () => {
  test('字体/字号/行距不再同显「默认」，各自显示控件语义值', () => {
    renderEditor()
    // dogfood 反馈的病根：三个下拉的按钮文案全是「默认」。
    expect(screen.getByLabelText('字体').textContent).toBe('默认字体')
    expect(screen.getByLabelText('字号').textContent).toBe(String(COMPOSE_FONT_SIZE_DEFAULT_PX))
    // 行距默认档显示的是实际生效数值（撰写行距设置默认 1.5），不是「默认」二字。
    expect(screen.getByLabelText('行距').textContent).toBe('1.5')
    expect(screen.getByLabelText('标题格式').textContent).toBe('正文')
  })

  test('选中字号后按钮跟随显示该值', async () => {
    const editor = renderEditor()
    act(() => {
      editor.commands.selectAll()
    })
    fireEvent.click(screen.getByLabelText('字号'))
    fireEvent.click(await screen.findByRole('option', { name: '24' }))
    expect(screen.getByLabelText('字号').textContent).toBe('24')
  })

  test('默认字号镜像 index.css（跨构件手抄一致性闸）', async () => {
    const { readRendererCss } = await import('../helpers/readRendererCss')
    const css = readRendererCss()
    // 只匹配 `.folder-draft-editor .ProseMirror {`（后跟其它选择器的规则不算），
    // 且必须唯一 —— 抽取失败/抽到多份都要红，而不是静默放行。
    const blocks = css.match(/\.folder-draft-editor \.ProseMirror \{[^}]*\}/g)
    expect(blocks).toHaveLength(1)
    const px = blocks![0].match(/font-size:\s*(\d+(?:\.\d+)?)px/)
    expect(px).not.toBeNull()
    expect(Number(px![1])).toBe(COMPOSE_FONT_SIZE_DEFAULT_PX)
  })

  test('compose CSS 契约：加粗 700/保色、有序列表 28px 与三级嵌套、H1-H3/hr/img/mark', async () => {
    const { readRendererCss } = await import('../helpers/readRendererCss')
    const css = readRendererCss()
    expect(css).toContain('.folder-draft-editor .ProseMirror strong,')
    expect(css).toContain('font-weight: 700')
    expect(css).toContain('[style^="color:"] strong')
    expect(css).toContain('color: inherit')
    expect(css).toContain('.folder-draft-editor .ProseMirror ol { padding-left: 28px; }')
    expect(css).toContain('.folder-draft-editor .ProseMirror ol ol ol { list-style-type: lower-roman; }')
    expect(css).toContain('.folder-draft-editor .ProseMirror li > ul,')
    expect(css).toContain('.folder-draft-editor .ProseMirror li > ol { margin: 4px 0 0; }')
    expect(css).toContain('.folder-draft-editor .ProseMirror h1 { font-size: 20px;')
    expect(css).toContain('.folder-draft-editor .ProseMirror h2 { font-size: 17px;')
    expect(css).toContain('.folder-draft-editor .ProseMirror h3 { font-size: 15px;')
    expect(css).toContain('.folder-draft-editor .ProseMirror hr {')
    expect(css).toContain('.folder-draft-editor .ProseMirror img {')
    expect(css).toContain('.folder-draft-editor .ProseMirror mark {')
  })
})

describe('工具栏交互焦点与往返还原', () => {
  test('空选区选定字体颜色后继续输入，新文本保留该颜色且 Popover 不抢走焦点', async () => {
    const editor = renderEditor({ content: '<p>abc</p>' })
    const pm = document.querySelector('.ProseMirror') as HTMLElement
    act(() => {
      pm.focus()
      editor.commands.focus('end')
    })
    fireEvent.click(screen.getByLabelText('字体颜色'))
    fireEvent.click(await screen.findByRole('button', { name: '#CC2F24' }))
    await waitFor(() => expect(document.activeElement).toBe(pm))
    act(() => {
      editor.commands.insertContent('RedTail')
    })
    expect(editor.getHTML()).toContain('color: #CC2F24')
    expect(editor.getHTML()).toContain('RedTail')
  })

  test('rgb(...) 文本色回填时 swatch 色块仍匹配高亮', async () => {
    const editor = renderEditor({
      content: '<p><span style="color: rgb(204, 47, 36);">红字</span></p>'
    })
    act(() => {
      editor.commands.selectAll()
    })
    fireEvent.click(screen.getByLabelText('字体颜色'))
    const swatchBtn = await screen.findByRole('button', { name: '#CC2F24' })
    expect(swatchBtn.getAttribute('aria-pressed')).toBe('true')
  })

  test('双引号 canonical font-family 仍匹配工具栏字体下拉文案与选中项', async () => {
    const editor = renderEditor({
      content: '<p><span style="font-family: Georgia, &quot;Times New Roman&quot;, serif;">衬线文</span></p>'
    })
    act(() => {
      editor.commands.selectAll()
    })
    expect(screen.getByLabelText('字体').textContent).toContain('衬线')
    fireEvent.click(screen.getByLabelText('字体'))
    const opt = await screen.findByRole('option', { name: '衬线' })
    expect(opt.getAttribute('aria-selected')).toBe('true')
  })

  test('空选区插入链接时以 URL 文本插入带 href 的链接', () => {
    const editor = renderEditor({ content: '<p>visit </p>' })
    act(() => {
      editor.commands.focus('end')
    })
    fireEvent.click(screen.getByLabelText('链接'))
    const input = screen.getByPlaceholderText('链接地址')
    fireEvent.change(input, { target: { value: 'example.com' } })
    fireEvent.click(screen.getByLabelText('应用'))
    expect(editor.getHTML()).toContain('<a ')
    expect(editor.getHTML()).toContain('href="https://example.com"')
    expect(editor.getText()).toContain('example.com')
  })

  test('出站高亮 <span data-ma-hl> 与 @mention 回填 TipTap 后不串味成 textStyle/bold 且可清除高亮', () => {
    const raw =
      '<p><mark data-color="#F5E342" style="background-color: #F5E342; color: inherit;">黄底</mark> ' +
      '<span class="compose-mention text-coral font-medium" data-type="mention" data-id="alice@acme.test" data-label="Alice Chen">@Alice Chen</span></p>'
    const outbound = serializeEmailComposerHtml(raw)
    expect(outbound).toContain(COMPOSE_HIGHLIGHT_ATTR)
    const { html: stripped } = stripComposeLineHeightWrapper(outbound)
    const reloaded = renderEditor({ content: stripped })

    const para = reloaded.getJSON().content?.[0]
    const nodes = para?.content ?? []
    const hlText = nodes.find((n) => 'text' in n && n.text === '黄底')
    expect(hlText?.marks).toEqual([{ type: 'highlight', attrs: { color: '#f5e342' } }])

    const mentionNode = nodes.find((n) => n.type === 'mention')
    expect(mentionNode?.marks ?? []).toEqual([])

    act(() => {
      reloaded.chain().setTextSelection({ from: 1, to: 3 }).unsetHighlight().run()
    })
    expect(reloaded.isActive('highlight')).toBe(false)
    expect(reloaded.getHTML()).not.toContain('<mark')
  })
})

describe('table paste normalization', () => {
  test('rectangular TSV becomes rows/cells; prose and ragged TSV stay plain', () => {
    expect(parseTsvTable('A\tB\n1\t2')).toEqual([
      ['A', 'B'],
      ['1', '2']
    ])
    expect(parseTsvTable('ordinary prose')).toBeNull()
    expect(parseTsvTable('A\tB\n1')).toBeNull()
  })

  test('paste TSV inserts an editable table through the ProseMirror plugin', () => {
    const editor = renderEditor({ content: '<p></p>' })
    const editable = document.querySelector('.ProseMirror')
    if (!(editable instanceof HTMLElement)) throw new Error('ProseMirror root not found')
    act(() => editor.commands.focus('end'))
    fireEvent.paste(editable, {
      clipboardData: {
        types: ['text/plain'],
        files: [],
        getData: (type: string) => (type === 'text/plain' ? 'Name\tAmount\nAlpha\t42' : '')
      }
    })
    expect(editor.getHTML()).toContain('<table')
    expect(editor.getHTML()).toContain('Alpha')
    expect(editor.getHTML().match(/<td/g)).toHaveLength(4)
  })

  test('paste Office HTML keeps the table and removes mso-only markup', () => {
    const editor = renderEditor({ content: '<p></p>' })
    const editable = document.querySelector('.ProseMirror')
    if (!(editable instanceof HTMLElement)) throw new Error('ProseMirror root not found')
    act(() => editor.commands.focus('end'))
    const officeHtml =
      '<style>.x{mso-padding-alt:0}</style><table class="MsoTableGrid"><tr><td>A</td><td>B</td></tr></table>'
    fireEvent.paste(editable, {
      clipboardData: {
        types: ['text/html', 'text/plain'],
        files: [],
        getData: (type: string) => {
          if (type === 'text/html') return officeHtml
          if (type === 'text/plain') return 'A\tB'
          return ''
        }
      }
    })
    expect(editor.getHTML()).toContain('<table')
    expect(editor.getHTML()).toContain('<td')
    expect(editor.getHTML()).not.toMatch(/mso-|MsoTableGrid/i)
  })
})

describe('slash 块菜单', () => {
  test('filterSlashItems：面板没接撰写动作时只有排版块和表格', () => {
    expect(filterSlashItems('').map((i) => i.id)).toEqual([
      'h1',
      'h2',
      'h3',
      'ul',
      'ol',
      'quote',
      'code',
      'hr',
      'table'
    ])
  })

  test('撰写动作一组：能用的才列出；选中先删掉斜杠片段再交给面板（compose-n12）', () => {
    const run = vi.fn()
    const actions = { run, available: (id: string) => id !== 'library' }
    const ids = filterSlashItems('', actions).map((i) => i.id)
    expect(ids).toEqual(
      expect.arrayContaining(['signature', 'attach', 'polish', 'shorten', 'formal', 'translate'])
    )
    expect(ids).not.toContain('library')
    expect(filterSlashItems('润色', actions).map((i) => i.id)).toEqual(['polish'])
    expect(filterSlashItems('fujian', actions).map((i) => i.id)).toEqual(['attach'])

    const editor = renderEditor({ content: '<p>你好/</p>' })
    const polish = SLASH_ITEMS.find((i) => i.id === 'polish')!
    act(() => polish.run(editor, { from: 3, to: 4 }))
    expect(editor.getText()).toBe('你好')
  })

  test('/表格：删掉斜杠片段并插入 3×3 表格', () => {
    const editor = renderEditor({ content: '<p>/</p>' })
    act(() => SLASH_ITEMS.find((i) => i.id === 'table')!.run(editor, { from: 1, to: 2 }))
    expect(editor.getHTML()).toContain('<table')
    expect(editor.getText()).not.toContain('/')
  })

  test('filterSlashItems：kw / 本地化标题 / 拼音均可过滤', () => {
    expect(filterSlashItems('h1').map((i) => i.id)).toEqual(['h1'])
    expect(filterSlashItems('引用').map((i) => i.id)).toEqual(['quote'])
    expect(filterSlashItems('daima').map((i) => i.id)).toEqual(['code'])
    expect(filterSlashItems('zzz-no-match')).toHaveLength(0)
  })

  test('slash 项 run：删除触发文本并应用块（h1 / hr）', () => {
    const editor = renderEditor({ content: '<p>/</p>' })
    const h1 = SLASH_ITEMS.find((i) => i.id === 'h1')!
    act(() => {
      h1.run(editor, { from: 1, to: 2 })
    })
    expect(editor.getHTML()).toContain('<h1')
    expect(editor.getText()).not.toContain('/')

    const editor2 = renderEditor({ content: '<p>/</p>' })
    const hr = SLASH_ITEMS.find((i) => i.id === 'hr')!
    act(() => {
      hr.run(editor2, { from: 1, to: 2 })
    })
    expect(editor2.getHTML()).toContain('<hr')
  })
})

describe('@mention', () => {
  test('createMentionSuggestion.items：走注入的数据源并截断到 6 条', async () => {
    const many: ContactSuggestion[] = Array.from({ length: 9 }, (_, i) => ({
      email: `u${i}@acme.test`,
      score: i
    }))
    const fetchContacts = vi.fn(async (q: string) => many.filter((c) => c.email.includes(q)))
    const sugg = createMentionSuggestion({ fetchContacts })
    const items = await sugg.items!({ query: 'u', editor: null as never })
    expect(fetchContacts).toHaveBeenCalledWith('u')
    expect(items).toHaveLength(6)
  })

  test('createMentionSuggestion.items：数据源抛错 → 空列表，菜单说联系人查不到（compose-n10）', async () => {
    const sugg = createMentionSuggestion({
      fetchContacts: vi.fn(async () => {
        throw new Error('offline')
      })
    })
    const items = await sugg.items!({ query: 'x', editor: null as never })
    expect(items).toEqual([])
    render(<MentionMenu items={items} command={vi.fn()} query="x" />)
    expect(screen.getByText('联系人查不到，稍后再试')).toBeTruthy()
  })

  test('MentionMenu：输入了字却没有匹配 → 一行「没有匹配的联系人」；只敲了 @ 时不出菜单', () => {
    const { unmount } = render(<MentionMenu items={[]} command={vi.fn()} query="zz" />)
    expect(screen.getByText('没有匹配的联系人')).toBeTruthy()
    unmount()
    const { container } = render(<MentionMenu items={[]} command={vi.fn()} query="" />)
    expect(container.textContent).toBe('')
  })

  test('MentionMenu：点击项 → onPick(contact) + command({id,label})；无姓名回退邮箱', () => {
    const command = vi.fn()
    const onPick = vi.fn()
    render(<MentionMenu items={CONTACTS} command={command} onPick={onPick} />)
    fireEvent.click(screen.getByText('alice@acme.test'))
    expect(onPick).toHaveBeenCalledWith(CONTACTS[0])
    expect(command).toHaveBeenCalledWith({ id: 'alice@acme.test', label: 'Alice Chen' })
    // 无姓名联系人的姓名行回退显示邮箱 → 该文本出现两次（姓名行 + 邮箱行）。
    fireEvent.click(screen.getAllByText('noname@acme.test')[0])
    expect(command).toHaveBeenLastCalledWith({
      id: 'noname@acme.test',
      label: 'noname@acme.test'
    })
  })

  test('MentionMenu：↑/↓/Enter 键盘导航经 ref 句柄', () => {
    const command = vi.fn()
    const ref = { current: null as SuggestMenuHandle | null }
    render(<MentionMenu items={CONTACTS} command={command} ref={ref} />)
    const key = (k: string): boolean =>
      ref.current!.onKeyDown({ event: new KeyboardEvent('keydown', { key: k }) } as never)
    act(() => {
      expect(key('ArrowDown')).toBe(true)
    })
    act(() => {
      expect(key('Enter')).toBe(true)
    })
    expect(command).toHaveBeenCalledWith({ id: 'bob@acme.test', label: 'Bob Li' })
  })

  test('异步乱序（codex F2）：慢的旧 update 整体丢弃，不安装旧 command/range', async () => {
    const d1 = deferred<ContactSuggestion[]>()
    const d2 = deferred<ContactSuggestion[]>()
    const queue = [d1.promise, d2.promise]
    const fetchContacts = vi.fn((_q: string) => queue.shift()!)
    const editor = renderEditor({ options: { fetchContacts } })
    // update A：query 'al'（d1 慢包在途）→ update B：query 'ali'（d2 快包）。
    await act(async () => {
      editor.chain().focus('end').insertContent(' @al').run()
    })
    await act(async () => {
      editor.commands.insertContent('i')
    })
    // 新代际（B）先回 → 菜单按 B 渲染。
    await act(async () => {
      d2.resolve([CONTACTS[1]])
      await new Promise((r) => setTimeout(r, 0))
    })
    await waitFor(() => expect(screen.getByText('Bob Li')).toBeTruthy())
    // 旧代际（A）慢包后到 → 整个 update（items+command+range+query）被丢弃：
    // 菜单不被旧结果覆盖，旧 range 的 command 不上位。
    await act(async () => {
      d1.resolve([CONTACTS[0]])
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(screen.queryByText('Alice Chen')).toBeNull()
    expect(screen.getByText('Bob Li')).toBeTruthy()
    // 选中 → 走的是新代际 command（range 覆盖 '@ali' 全量）：无查询文本残留
    //（若旧代际 range（只盖 '@al'）上位，会留下孤儿 'i'）。
    await act(async () => {
      fireEvent.click(screen.getByText('Bob Li'))
    })
    expect(editor.getHTML()).toContain('data-id="bob@acme.test"')
    expect(editor.getText().trim()).toBe('hello world @Bob Li')
    act(() => {
      editor.destroy() // 收场：卸掉挂在 body 上的浮层
    })
  })

  test('@ 触发（控制组）：pending 回包后菜单正常渲染到 body', async () => {
    const d = deferred<ContactSuggestion[]>()
    const editor = renderEditor({ options: { fetchContacts: () => d.promise } })
    await act(async () => {
      editor.chain().focus('end').insertContent(' @').run()
    })
    d.resolve(CONTACTS)
    await waitFor(() => expect(screen.getByText('Alice Chen')).toBeTruthy())
    act(() => {
      editor.destroy() // 收场：卸掉挂在 body 上的浮层
    })
  })

  test('editor destroy 后 pending 回包 → 不渲染菜单、不向 body 挂浮层', async () => {
    const d = deferred<ContactSuggestion[]>()
    const editor = renderEditor({ options: { fetchContacts: () => d.promise } })
    await act(async () => {
      editor.chain().focus('end').insertContent(' @').run()
    })
    act(() => {
      editor.destroy() // composer 关闭；suggestion 的 items() 仍在途
    })
    await act(async () => {
      d.resolve(CONTACTS)
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(screen.queryByText('Alice Chen')).toBeNull()
    expect(document.body.querySelector('.react-renderer')).toBeNull()
  })

  test('mention 节点插入：label=姓名 id=email，序列化为 @姓名', () => {
    const editor = renderEditor()
    act(() => {
      editor.commands.insertContent({
        type: 'mention',
        attrs: { id: 'alice@acme.test', label: 'Alice Chen' }
      })
    })
    const html = editor.getHTML()
    expect(html).toContain('data-id="alice@acme.test"')
    expect(html).toContain('@Alice Chen')
  })
})

// ── URL 粘贴到选区（composeLinkPaste + Link.linkOnPaste 兜底） ─────────

function pasteText(text: string): void {
  const editable = document.querySelector('.ProseMirror')
  if (!(editable instanceof HTMLElement)) throw new Error('ProseMirror root not found')
  fireEvent.paste(editable, {
    clipboardData: {
      types: ['text/plain'],
      files: [],
      getData: (type: string) => (type === 'text/plain' ? text : '')
    }
  })
}

describe('URL 粘贴到选区', () => {
  test('选中文本粘贴 URL → 套 link 且文本不变', () => {
    const editor = renderEditor() // content '<p>hello world</p>'
    act(() => editor.commands.setTextSelection({ from: 1, to: 6 }))
    pasteText('https://example.com/x')
    expect(editor.getAttributes('link').href).toBe('https://example.com/x')
    expect(editor.state.doc.textContent).toBe('hello world')
  })

  test('linkify 精确匹配失配的 URL（尾括号）也套 link — composeLinkPaste 兜底', () => {
    // Link.linkOnPaste 要求 linkify 解析值与剪贴板逐字相等，wiki 式尾括号 URL 会
    // 失配回落成替换粘贴；composeLinkPaste 只看 scheme，href = 剪贴板原文。
    const editor = renderEditor()
    act(() => editor.commands.setTextSelection({ from: 1, to: 6 }))
    pasteText('https://en.wikipedia.org/wiki/Foo_(bar)')
    expect(editor.getAttributes('link').href).toBe('https://en.wikipedia.org/wiki/Foo_(bar)')
    expect(editor.state.doc.textContent).toBe('hello world')
  })

  test('无选区粘贴 URL → 现状不回归：URL 作为文本插入', () => {
    const editor = renderEditor({ content: '<p>hi</p>' })
    act(() => editor.commands.focus('end'))
    pasteText('https://example.com/x')
    expect(editor.state.doc.textContent).toContain('https://example.com/x')
  })

  test('多词文本粘贴到选区 → 正常替换粘贴（不套 link）', () => {
    const editor = renderEditor()
    act(() => editor.commands.setTextSelection({ from: 1, to: 6 }))
    pasteText('see https://example.com/x please')
    expect(editor.isActive('link')).toBe(false)
    expect(editor.state.doc.textContent).toContain('see https://example.com/x please')
  })
})

// ── 链接弹框：不预填 scheme，提交才补全 ────────────────────────────────

describe('链接弹框 scheme 处理', () => {
  test('打开弹框不预填 https://（输入框为空）', () => {
    renderEditor()
    fireEvent.click(screen.getByLabelText('链接'))
    const input = screen.getByPlaceholderText('链接地址')
    expect((input as HTMLInputElement).value).toBe('')
  })

  test('无 scheme 输入 example.com → 提交补全为 https://example.com', () => {
    const editor = renderEditor()
    act(() => editor.commands.selectAll())
    fireEvent.click(screen.getByLabelText('链接'))
    const input = screen.getByPlaceholderText('链接地址')
    fireEvent.change(input, { target: { value: 'example.com' } })
    fireEvent.click(screen.getByLabelText('应用'))
    expect(editor.getAttributes('link').href).toBe('https://example.com')
  })

  test('链接框、图片框按 Esc 取消：焦点回到正文（compose-n11）', async () => {
    const editor = renderEditor()
    fireEvent.click(screen.getByLabelText('链接'))
    fireEvent.keyDown(screen.getByPlaceholderText('链接地址'), { key: 'Escape' })
    expect(screen.queryByPlaceholderText('链接地址')).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(editor.view.dom))
    act(() => (document.activeElement as HTMLElement).blur())
    fireEvent.click(screen.getByLabelText('插入图片'))
    fireEvent.keyDown(screen.getByPlaceholderText('图片地址'), { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(editor.view.dom))
  })

  test('链接框里输入法组词时：回车不应用，Esc 不收起也不传出去', () => {
    const editor = renderEditor()
    act(() => editor.commands.selectAll())
    fireEvent.click(screen.getByLabelText('链接'))
    const input = screen.getByPlaceholderText('链接地址')
    fireEvent.change(input, { target: { value: 'example.com' } })
    const outside = vi.fn()
    document.addEventListener('keydown', outside)
    try {
      // Safari 里 isComposing 已经是 false，只剩 keyCode 229；撰写面板只认前者，收到 Esc 会关闭。
      for (const isComposing of [true, false]) {
        fireEvent.keyDown(input, { key: 'Enter', isComposing, keyCode: 229 })
        fireEvent.keyDown(input, { key: 'Escape', isComposing, keyCode: 229 })
      }
    } finally {
      document.removeEventListener('keydown', outside)
    }
    expect(outside).not.toHaveBeenCalled()
    expect(input.isConnected).toBe(true)
    expect(editor.isActive('link')).toBe(false)

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(editor.getAttributes('link').href).toBe('https://example.com')
  })

  test('mailto: 输入不被补全', () => {
    const editor = renderEditor()
    act(() => editor.commands.selectAll())
    fireEvent.click(screen.getByLabelText('链接'))
    const input = screen.getByPlaceholderText('链接地址')
    fireEvent.change(input, { target: { value: 'mailto:a@b.test' } })
    fireEvent.click(screen.getByLabelText('应用'))
    expect(editor.getAttributes('link').href).toBe('mailto:a@b.test')
  })
})

// ── 内联图片：粘贴 / 拖放 → data URL 直嵌正文 ─────────────────────────

function makeImage(name: string, type = 'image/png'): File {
  return new File([new Uint8Array([137, 80, 78, 71])], name, { type })
}

/** 真造 4MB Blob 慢；小文件 + 实例级 size 覆写模拟超限（对齐 ComposeAttachmentsDnd）。 */
function makeOversizeImage(name: string): File {
  const f = makeImage(name)
  Object.defineProperty(f, 'size', { value: MAX_INLINE_IMAGE_BYTES + 1 })
  return f
}

function pasteFiles(files: File[], html = ''): void {
  const editable = document.querySelector('.ProseMirror')
  if (!(editable instanceof HTMLElement)) throw new Error('ProseMirror root not found')
  fireEvent.paste(editable, {
    clipboardData: {
      types: html ? ['text/html', 'Files'] : ['Files'],
      files,
      getData: (type: string) => (type === 'text/html' ? html : '')
    }
  })
}

/** DOM 层拖放在 happy-dom 没有布局（PM 的 drop 入口先 posAtCoords 早退），这里
 *  经 PluginKey 定位 composeInlineImage 插件、直接驱动它的 handleDrop 测命令层。 */
function findDropHandler(
  editor: Editor
): (view: unknown, event: unknown, slice: unknown, moved: boolean) => boolean {
  const plugin = COMPOSE_INLINE_IMAGE_PLUGIN_KEY.get(editor.state)
  const handler = plugin?.props.handleDrop
  if (typeof handler !== 'function') throw new Error('composeInlineImage handleDrop not found')
  // 实现是箭头函数不读 this，直接断言成宽签名调用即可。
  return handler as unknown as (
    view: unknown,
    event: unknown,
    slice: unknown,
    moved: boolean
  ) => boolean
}

describe('内联图片粘贴 / 拖放', () => {
  test('粘贴剪贴板图片（无 HTML）→ data URL 内联插入', async () => {
    const editor = renderEditor({ content: '<p></p>' })
    act(() => editor.commands.focus('end'))
    pasteFiles([makeImage('shot.png')])
    await waitFor(() => expect(editor.getHTML()).toContain('src="data:image/png;base64'))
  })

  test('粘贴超限图片 → toast 提示且不插入', async () => {
    vi.mocked(toastError).mockClear()
    const editor = renderEditor({ content: '<p></p>' })
    pasteFiles([makeOversizeImage('big.png')])
    await waitFor(() => expect(vi.mocked(toastError)).toHaveBeenCalled())
    expect(editor.getHTML()).not.toContain('<img')
  })

  test('剪贴板带 HTML 的图片粘贴不抢 — 走默认解析（远程 img 直插，现状）', () => {
    const editor = renderEditor({ content: '<p></p>' })
    pasteFiles([makeImage('shot.png')], '<img src="https://remote.test/x.png">')
    expect(editor.getHTML()).toContain('https://remote.test/x.png')
    expect(editor.getHTML()).not.toContain('data:image/png')
  })

  test('拖放图片文件 → 内联插入并在事件上打消费标记', async () => {
    const editor = renderEditor({ content: '<p></p>' })
    const handleDrop = findDropHandler(editor)
    const event = {
      dataTransfer: { files: [makeImage('pic.png')] },
      clientX: 0,
      clientY: 0,
      preventDefault: vi.fn()
    }
    const handled = handleDrop(editor.view, event, null, false)
    expect(handled).toBe(true)
    expect((event as unknown as Record<string, unknown>)[COMPOSE_INLINE_IMAGE_DROP_FLAG]).toBe(true)
    await waitFor(() => expect(editor.getHTML()).toContain('src="data:image/png;base64'))
  })

  test('拖放混入非图片 / 超限图 → 整批不吞（交还附件链），不打标记', async () => {
    const editor = renderEditor({ content: '<p></p>' })
    const handleDrop = findDropHandler(editor)
    const before = editor.getHTML()
    for (const files of [
      [
        makeImage('pic.png'),
        new File([new Uint8Array([1])], 'doc.pdf', { type: 'application/pdf' })
      ],
      [makeOversizeImage('big.png')]
    ]) {
      const event = { dataTransfer: { files }, clientX: 0, clientY: 0, preventDefault: vi.fn() }
      expect(handleDrop(editor.view, event, null, false)).toBe(false)
      expect(
        (event as unknown as Record<string, unknown>)[COMPOSE_INLINE_IMAGE_DROP_FLAG]
      ).toBeUndefined()
    }
    await new Promise((r) => setTimeout(r, 10))
    expect(editor.getHTML()).toBe(before)
  })
})

describe('格式工具栏的布局与键盘', () => {
  const buttons = (): HTMLButtonElement[] =>
    Array.from(
      screen
        .getByRole('toolbar', { name: '格式工具栏' })
        .querySelectorAll<HTMLButtonElement>('button')
    ).filter((b) => !b.disabled && b.closest('[inert]') === null)
  const names = (): (string | null)[] =>
    buttons().map((b) => b.getAttribute('aria-label') ?? b.textContent)

  test('默认只有常用的几个，其余在「更多格式」里；展开状态下次还在', () => {
    renderEditor({})
    expect(names()).toEqual([
      '加粗',
      '斜体',
      '下划线',
      '无序列表',
      '有序列表',
      '链接',
      '插入图片',
      '提及联系人（@），并加到收件人',
      '更多格式'
    ])
    const more = screen.getByRole('button', { name: '更多格式' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(more)
    expect(names()).toContain('删除线')
    cleanup()
    renderEditor({})
    expect(names()).toContain('删除线')
    fireEvent.click(screen.getByRole('button', { name: '更多格式' }))
    expect(names()).not.toContain('删除线')
  })

  test('只占一个 Tab 停靠点，← → Home End 移动并循环', () => {
    renderEditor({})
    const list = buttons()
    const stops = (): HTMLButtonElement[] => buttons().filter((b) => b.tabIndex === 0)
    expect(stops()).toEqual([list[0]])
    const go = (key: string): void =>
      act(() => void fireEvent.keyDown(document.activeElement!, { key }))
    act(() => list[0].focus())
    go('ArrowRight')
    expect(document.activeElement).toBe(list[1])
    expect(stops()).toEqual([list[1]])
    go('End')
    expect(document.activeElement).toBe(list.at(-1))
    go('ArrowRight')
    expect(document.activeElement).toBe(list[0])
    go('ArrowLeft')
    expect(document.activeElement).toBe(list.at(-1))
    go('Home')
    expect(document.activeElement).toBe(list[0])
  })

  test('链接输入框里的 ← Home 归输入框', () => {
    renderEditor({})
    fireEvent.click(screen.getByRole('button', { name: '链接' }))
    const input = screen.getByPlaceholderText('链接地址')
    act(() => input.focus())
    expect(fireEvent.keyDown(input, { key: 'Home' })).toBe(true)
    expect(document.activeElement).toBe(input)
  })
})
