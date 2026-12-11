// @vitest-environment happy-dom
//
// 资料库写入的审批卡：落点写成资料库里看到的名字，不认识的根原样显示，真实路径留在悬停里。

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

vi.mock('@shared/components/library/hooks', () => ({
  useLibraryFileQuery: () => ({ data: undefined })
}))
vi.mock('@shared/components/email/TranslatedBody', () => ({
  TranslatedBody: ({ text }: { text: string }) => <div>{text}</div>
}))

import i18n from '@shared/i18n'
import { LibraryWriteCard } from '@shared/assistant/tools/library/LibraryWriteCard'

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})
afterEach(cleanup)

function mount(toolName: string, args: Record<string, unknown>): void {
  render(
    <LibraryWriteCard
      {...({
        toolName,
        args,
        argsText: JSON.stringify(args),
        status: { type: 'requires-action', reason: 'interrupt' },
        respondToApproval: vi.fn()
      } as unknown as ToolCallMessagePartProps)}
    />
  )
}

describe('LibraryWriteCard', () => {
  test('移动：来处和去处都显示资料库里的名字', () => {
    mount('library_move', { path: 'my-docs/合同/a.md', target_path: 'agent-docs/a.md' })
    expect(screen.getByText('我的文档 / 合同 / a.md').getAttribute('title')).toBe(
      'my-docs/合同/a.md'
    )
    expect(screen.getByText('Agents 文档 / a.md')).toBeTruthy()
  })

  test('AI 给的路径不在已知的根下 → 原样显示，不露出文案代号', () => {
    mount('library_write', { mode: 'create_new', path: 'notes/a.md', content: 'x' })
    expect(screen.getByText('notes / a.md')).toBeTruthy()
  })
})
