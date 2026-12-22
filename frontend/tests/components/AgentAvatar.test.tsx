// @vitest-environment happy-dom
//
// 身份解析：恒返回 bot 外观；空值、坏值、上传态按 id 派生；旧形状和 oreo 配置读取时换算。
// 编辑器：Bot / 上传两个标签、画法、现成形象、自定义里的形状颜色表情、重置。
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import type { AgentAvatarConfig } from '@shared/api/types'
import i18n from '@shared/i18n'
import zh from '@shared/i18n/locales/zh-CN'
import { BOT_AVATAR_COLORS } from '../../src/shared/bot-avatar/colors'
import { BOT_AVATAR_SHAPES } from '../../src/shared/bot-avatar/shapes'
import { deriveBotAvatar, mapLegacyGeneratedToBot } from '../../src/shared/bot-avatar/random'
import { AgentAvatar, AgentAvatarEditor } from '../../src/shared/components/agents/AgentAvatar'
import {
  isAgentAvatarImage,
  resolveAgentAvatar
} from '../../src/shared/components/agents/agentAvatarIdentity'
import {
  AVATAR_SHELL_CARD_SIZE,
  avatarShellClass,
  avatarShellRadiusClass,
  AVATAR_SHELL_RADIUS_CLASSES,
  AVATAR_SHELL_RADIUS_RATIO
} from '../../src/shared/components/agents/avatarShell'

await i18n.changeLanguage('zh-CN')

afterEach(cleanup)

describe('AgentAvatar identity（bot 语义）', () => {
  test('空 config 按 id 派生稳定 bot config（词表内）', () => {
    const first = resolveAgentAvatar('daily_email_digest')
    const second = resolveAgentAvatar('daily_email_digest')
    expect(second).toEqual(first)
    expect(first.type).toBe('bot')
    expect(BOT_AVATAR_SHAPES).toContain(first.shape)
    expect(BOT_AVATAR_COLORS).toContain(first.color)
    expect(first).toEqual(deriveBotAvatar('daily_email_digest'))
  })

  test('显式 bot 合法身份优先；词表越域回落 id 派生', () => {
    const explicit = { type: 'bot' as const, shape: 'triangle' as const, color: 'teal' as const }
    expect(resolveAgentAvatar('custom', explicit)).toEqual(explicit)
    expect(
      resolveAgentAvatar('custom', { type: 'bot', shape: 'triangle', color: 'neon' as never })
    ).toEqual(resolveAgentAvatar('custom'))
    expect(
      resolveAgentAvatar('custom', { type: 'bot', shape: 'star' as never, color: 'teal' })
    ).toEqual(resolveAgentAvatar('custom'))
  })

  test.each([
    ['hex', 'hexagon'],
    ['mickey', 'cloud'],
    ['blob', 'circle'],
    ['sphere', 'circle'],
    ['kirby', 'pebble']
  ])('存着旧形状 %s：显示成 %s，颜色和其他选项保留', (stored, shown) => {
    expect(
      resolveAgentAvatar('custom', {
        type: 'bot',
        shape: stored as never,
        color: 'teal',
        style: 'plush',
        expression: 'happy'
      })
    ).toEqual({ type: 'bot', shape: shown, color: 'teal', style: 'plush', expression: 'happy' })
  })

  test('旧形状配上不认识的颜色：按 id 派生，不拼凑', () => {
    expect(
      resolveAgentAvatar('custom', { type: 'bot', shape: 'hex' as never, color: 'neon' as never })
    ).toEqual(resolveAgentAvatar('custom'))
  })

  test('legacy oreo 生成式行 → 确定性换脸（bloom/rose → pebble/teal）', () => {
    const legacy = { shape: 'bloom' as const, palette: 'rose', variant_id: 'v1' }
    expect(resolveAgentAvatar('custom', legacy)).toEqual({
      type: 'bot',
      shape: 'pebble',
      color: 'teal'
    })
    // 同 shape+palette 恒同脸（variant_id 有意不进 hash），与 agentId 无关。
    expect(resolveAgentAvatar('another_agent', { shape: 'bloom', palette: 'rose' })).toEqual(
      mapLegacyGeneratedToBot({ shape: 'bloom', palette: 'rose' })
    )
  })

  test('legacy 坏值（越域 shape / 空 palette）回落 id 派生', () => {
    expect(resolveAgentAvatar('custom', { shape: 'sunrise' as never, palette: 'rose' })).toEqual(
      resolveAgentAvatar('custom')
    )
    expect(resolveAgentAvatar('custom', { shape: 'nova', palette: '' })).toEqual(
      resolveAgentAvatar('custom')
    )
  })
})

describe('AgentAvatar 上传态判别（WP7 语义回归，一个字节不变）', () => {
  const DATA_URI = `data:image/webp;base64,${'A'.repeat(40)}`

  test('只认 base64 data URI 的三个 mime —— 外链 / 坏形状 / 生成式 / bot 一律 false', () => {
    expect(isAgentAvatarImage({ type: 'image', data: DATA_URI })).toBe(true)
    expect(isAgentAvatarImage({ type: 'image', data: `data:image/png;base64,QUJD` })).toBe(true)
    // 外链会让本地渲染发网络请求（追踪像素 / 离线空图）；svg 可带脚本。
    expect(isAgentAvatarImage({ type: 'image', data: 'https://example.test/a.png' })).toBe(false)
    expect(isAgentAvatarImage({ type: 'image', data: 'data:image/svg+xml;base64,QUJD' })).toBe(
      false
    )
    expect(isAgentAvatarImage({ type: 'image', data: '' })).toBe(false)
    expect(isAgentAvatarImage({ shape: 'nova', palette: 'aurora-pink' })).toBe(false)
    expect(isAgentAvatarImage({ type: 'bot', shape: 'triangle', color: 'teal' })).toBe(false)
    expect(isAgentAvatarImage(null)).toBe(false)
  })

  test('上传态没有 shape/color → 回落 id 派生的外观', () => {
    expect(resolveAgentAvatar('custom', { type: 'image', data: DATA_URI })).toEqual(
      resolveAgentAvatar('custom')
    )
  })
})

const DATA_URI = `data:image/webp;base64,${'A'.repeat(40)}`
const names = zh.agents.avatar

function editor(value: AgentAvatarConfig | null): ReturnType<typeof vi.fn> {
  const onChange = vi.fn()
  render(<AgentAvatarEditor agentId="daily" value={value} onChange={onChange} />)
  return onChange
}
const customize = (): HTMLElement => screen.getByTestId('avatar-customize')
const group = (id: string): ReturnType<typeof within> => within(screen.getByTestId(id))
const pressed = (id: string): (string | null)[] =>
  group(id)
    .getAllByRole('button')
    .filter((b) => b.getAttribute('aria-pressed') === 'true')
    .map((b) => b.getAttribute('aria-label'))

describe('AgentAvatarEditor', () => {
  test('Bot 标签：先只有 8 个现成形象，展开自定义才有形状、颜色、表情', () => {
    editor(null)
    expect(group('avatar-preset-row').getAllByRole('button')).toHaveLength(8)
    expect(screen.queryByTestId('avatar-shape-grid')).toBeNull()
    expect(customize().getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(customize())
    expect(customize().getAttribute('aria-expanded')).toBe('true')
    expect(group('avatar-shape-grid').getAllByRole('button')).toHaveLength(14)
    expect(group('avatar-color-grid').getAllByRole('button')).toHaveLength(11)
    expect(group('avatar-expression-grid').getAllByRole('button')).toHaveLength(8)
  })

  test('切到上传标签，Bot 的选项和画法都收起', () => {
    editor(null)
    expect(screen.queryByTestId('avatar-upload-input')).toBeNull()
    fireEvent.click(screen.getByTestId('avatar-tab-upload'))
    expect(screen.getByTestId('avatar-upload-input')).toBeTruthy()
    expect(screen.queryByTestId('avatar-preset-row')).toBeNull()
    expect(screen.queryByText(names.styleNames.plush)).toBeNull()
  })

  test('上传图身份初始落上传标签', () => {
    editor({ type: 'image', data: DATA_URI })
    expect(screen.getByTestId('avatar-upload-input')).toBeTruthy()
    expect(screen.queryByTestId('avatar-preset-row')).toBeNull()
  })

  test('选现成形象：换形状、颜色、表情，画法保留', () => {
    const onChange = editor({ type: 'bot', shape: 'diamond', color: 'gray', style: 'plush' })
    fireEvent.click(group('avatar-preset-row').getByLabelText(names.presetNames.pinkOctopus))
    expect(onChange).toHaveBeenCalledWith({
      type: 'bot',
      shape: 'octopus',
      color: 'pink',
      expression: 'surprised',
      style: 'plush'
    })
  })

  test('改其中一项，其余各项原样保留', () => {
    const value = {
      type: 'bot',
      shape: 'diamond',
      color: 'gray',
      style: 'plush',
      expression: 'sad'
    } as const
    const onChange = editor(value)
    fireEvent.click(customize())
    fireEvent.click(group('avatar-shape-grid').getByLabelText(names.shapeNames.ghost))
    fireEvent.click(group('avatar-color-grid').getByLabelText(names.colorNames.red))
    fireEvent.click(group('avatar-expression-grid').getByLabelText(names.expressionNames.happy))
    fireEvent.click(screen.getByText(names.styleNames.flat))
    expect(onChange.mock.calls.map(([next]) => next)).toEqual([
      { ...value, shape: 'ghost' },
      { ...value, color: 'red' },
      { ...value, expression: 'happy' },
      { ...value, style: 'flat' }
    ])
  })

  test('当前的选项有标记；没存表情时算平静', () => {
    editor({ type: 'bot', shape: 'circle', color: 'blue' })
    fireEvent.click(customize())
    expect(pressed('avatar-preset-row')).toEqual([names.presetNames.blueCircle])
    expect(pressed('avatar-shape-grid')).toEqual([names.shapeNames.circle])
    expect(pressed('avatar-color-grid')).toEqual([names.colorNames.blue])
    expect(pressed('avatar-expression-grid')).toEqual([names.expressionNames.neutral])
    expect(customize().textContent).toBe(names.customize)
  })

  test('不是现成形象时，按钮写「已自定义」，现成形象里没有选中的', () => {
    editor({ type: 'bot', shape: 'circle', color: 'blue', expression: 'happy' })
    expect(customize().textContent).toBe(names.customized)
    expect(pressed('avatar-preset-row')).toEqual([])
  })

  test('上传图身份切到 Bot 标签，标记的是 id 派生的外观', () => {
    editor({ type: 'image', data: DATA_URI })
    fireEvent.click(screen.getByTestId('avatar-tab-bot'))
    fireEvent.click(customize())
    expect(pressed('avatar-shape-grid')).toEqual([
      names.shapeNames[resolveAgentAvatar('daily').shape]
    ])
  })

  test('重置 → onChange(null)（写回派生态）', () => {
    const onChange = editor({ type: 'bot', shape: 'triangle', color: 'teal' })
    fireEvent.click(screen.getByTestId('avatar-reset'))
    expect(onChange).toHaveBeenCalledWith(null)
  })
})

describe('头像容器口径（avatarShell：圆角方形）', () => {
  test('圆角恒带 22% 上限、按尺寸分两档，且永远不是正圆', () => {
    // 上限的意义：token 是绝对 px，18px 位点上 8px ≈ 边长 44% ≈ 又变回圆。
    for (const size of [18, 20, 22, 24, 28, 40, 42, 48]) {
      const cls = avatarShellRadiusClass(size)
      expect(cls).toContain('22%')
      expect(cls).not.toContain('rounded-full')
    }
    expect(avatarShellRadiusClass(AVATAR_SHELL_CARD_SIZE - 1)).toContain('--r-ctl')
    expect(avatarShellRadiusClass(AVATAR_SHELL_CARD_SIZE)).toContain('--r-card')
    // 只用仓内 v3 圆角 token，不写死像素字面值。
    expect(avatarShellRadiusClass(20)).toMatch(/var\(--r-(ctl|card)\)/)
  })

  test('外壳恒裁切（否则圆角不生效）', () => {
    expect(avatarShellClass(40)).toContain('overflow-hidden')
    expect(avatarShellClass(40)).toContain('shrink-0')
  })

  // 🔴 一致性闸：`22%` 有两个载体 —— tailwind class 字面量（JIT 只认完整串，拼接的不生成
  // 样式）与数值常量 `AVATAR_SHELL_RADIUS_RATIO`（给交不出 CSS 圆角的位点用，如 FAB 的光环
  // 要沿同一条边界描 path）。这处镜像消灭不掉，故按本仓「跨边界手抄必建闸」纪律锁住：
  // 百分数从**真的 class 串**里抠出来比，不再抄第三遍。改任一处而不改另一处，这里必红。
  test('class 串里的百分数 === AVATAR_SHELL_RADIUS_RATIO（两个载体不许漂）', () => {
    expect(AVATAR_SHELL_RADIUS_CLASSES.length).toBeGreaterThan(0)
    for (const cls of AVATAR_SHELL_RADIUS_CLASSES) {
      const matched = cls.match(/,\s*(\d+(?:\.\d+)?)%\)/)
      // 抽取失败必须红：串的写法变了而闸悄悄不比了，比没有闸更危险。
      expect(matched, `无法从 class 串里抠出百分数：${cls}`).not.toBeNull()
      expect(Number(matched![1]) / 100).toBe(AVATAR_SHELL_RADIUS_RATIO)
    }
  })

  test('bot 头像没有外壳，不裁切', () => {
    const { container } = render(<AgentAvatar agentId="daily" config={null} size={42} />)
    expect(container.querySelector('[data-bot-avatar]')).toBe(container.firstElementChild)
    expect(container.innerHTML).not.toContain('overflow-hidden')
  })

  test('上传图跟随同一档（不留正圆特例 —— 混排列表里口径要一致）', () => {
    const DATA_URI = `data:image/webp;base64,${'A'.repeat(40)}`
    const { container } = render(
      <AgentAvatar agentId="daily" config={{ type: 'image', data: DATA_URI }} size={24} />
    )
    const shell = container.firstElementChild as HTMLElement
    expect(shell.className).toContain(avatarShellRadiusClass(24))
    const img = container.querySelector('img')
    expect(img?.className).not.toContain('rounded-full')
    // object-cover 兜非正方源那道防线不许被顺手删掉。
    expect(img?.className).toContain('object-cover')
  })
})

describe('选项放不下时换行，不出横向滚动条', () => {
  test('各组选项都会换行，编辑器里没有横向滚动容器', () => {
    editor(null)
    fireEvent.click(customize())
    // 列数由宽度算，不按条数写死
    expect(screen.getByTestId('avatar-shape-grid').className).toContain('auto-fill')
    for (const id of ['avatar-preset-row', 'avatar-color-grid', 'avatar-expression-grid']) {
      expect(screen.getByTestId(id).className).toContain('flex-wrap')
    }
    expect(document.body.innerHTML).not.toMatch(/overflow-x-(auto|scroll)/)
  })
})
