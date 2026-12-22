// @vitest-environment happy-dom
//
// AI FAB 的钮面：没有光环、有外投影；悬停只放大加提示，不换表情；眼睛跟随指针；
// 上传图是圆角方形；减少动效时不动。
//
// 套件默认减少动效（tests/setup.ts 全局），测动画要 allowMotion() 显式退出。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { readRendererCss } from '../../helpers/readRendererCss'

import type { AssistantIdentity } from '@shared/api/types'
import {
  __resetAssistantIdentity,
  primeAssistantIdentity
} from '@shared/assistant/assistantIdentity'
import {
  ChatFabAvatar,
  FAB_AVATAR_PX,
  FAB_IMAGE_RADIUS_PX
} from '@shared/assistant/modal/ChatFabAvatar'
import { ChatModalFab } from '@shared/assistant/modal/ChatModalFab'
import { AVATAR_SHELL_RADIUS_RATIO } from '@shared/components/agents/avatarShell'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { useActiveEmail } from '@shared/state/active-email'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'
import { MAIN_SLOT, useTabWorkspace } from '@shared/state/tab-workspace'

const getAssistantIdentity = vi.fn(
  async (): Promise<AssistantIdentity> => ({
    name: null,
    avatar: null
  })
)

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ chat: { getAssistantIdentity } })
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

/** 退出套件默认的 reduced-motion（先例：TurnPresence.test.tsx）。afterEach 统一 unstub。 */
function allowMotion(): void {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null
      }) as unknown as MediaQueryList
  )
}

// 交给 bot 头像的脸：素材自己的待机动画会一直改画面，比画面分不出是不是换了表情
const faces = vi.hoisted((): { id: string; gaze: { yaw: number } }[] => [])
vi.mock('@meowsora/bloub-react', async (load) => {
  const real = await load<typeof import('@meowsora/bloub-react')>()
  return {
    ...real,
    BloubBot: (props: React.ComponentProps<typeof real.BloubBot>) => {
      if (typeof props.expression === 'object') faces.push(props.expression)
      return <real.BloubBot {...props} />
    }
  }
})
const lastFace = (): { id: string; gaze: { yaw: number } } => faces[faces.length - 1]

function botFace(): Element | null {
  return document.querySelector('[data-bot-avatar]')
}

// 读法沿用 tests/components/ComposeEditor.test.tsx 的既有先例（happy-dom 下 import.meta.url
// 不是 file: scheme，`new URL(...)` 会炸）。
// 🔴 剥掉注释再断言：这些闸问的是「还有没有活的规则」，而讲清「为什么删」的注释里必然要
//    点这些类名 —— 不剥的话，写下那段来龙去脉本身就会把闸弄红（首次跑真踩了）。
const INDEX_CSS = readRendererCss().replace(/\/\*[\s\S]*?\*\//g, '')

beforeEach(() => {
  __resetAssistantIdentity()
  getAssistantIdentity.mockClear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('ChatFabAvatar — 光环已整层删除', () => {
  test('bot 身份：只剩头像本体，DOM 里没有任何光环层', () => {
    render(<ChatFabAvatar />)
    expect(botFace()).not.toBeNull()
    expect(document.querySelectorAll('[data-fab-halo]')).toHaveLength(0)
    expect(document.querySelector('[data-testid="chat-fab-halo"]')).toBeNull()
    expect(document.body.innerHTML).not.toMatch(/chat-fab-halo/)
  })

  test('上传图身份同样没有光环层（回落轮廓那条分支也一并删了）', () => {
    primeAssistantIdentity({
      name: null,
      avatar: { type: 'image', data: 'data:image/webp;base64,AAAA' }
    })
    render(<ChatFabAvatar />)
    expect(screen.getByTestId('chat-fab-avatar-image')).toBeTruthy()
    expect(document.querySelectorAll('[data-fab-halo]')).toHaveLength(0)
  })

  test('index.css 里 `.chat-fab-halo-*` 与其 keyframes 一起清干净（防只删 TSX 留死 CSS）', () => {
    expect(INDEX_CSS).not.toMatch(/chat-fab-halo/)
    expect(INDEX_CSS).not.toMatch(/rb-star-border|rb-star-spin/)
  })
})

describe('ChatFabAvatar — 外投影', () => {
  test('头像挂 .chat-fab-avatar', () => {
    render(<ChatFabAvatar />)
    const shell = document.querySelector('.chat-fab-avatar')
    expect(shell).not.toBeNull()
    // 投影必须罩住真正的钮面（bot svg 在它里面），不是挂在某个空壳上。
    expect(shell?.querySelector('[data-bot-avatar]')).not.toBeNull()
  })

  test('index.css 里该类用 drop-shadow —— 异形剪影套不了 box-shadow', () => {
    const rule = /\.chat-fab-avatar\s*\{([^}]*)\}/.exec(INDEX_CSS)
    expect(rule).not.toBeNull()
    expect(rule?.[1]).toMatch(/filter:\s*drop-shadow\(/)
    expect(rule?.[1]).not.toMatch(/box-shadow/)
  })
})

describe('ChatModalFab — hover 只放大 + tips，不换表情', () => {
  beforeEach(() => {
    useAIChatPanel.setState({ visible: false })
    // 09-02 —— FAB 的锚是激活的对象标签（邮件 / 事项）+ 其详情在显示；开一个邮件标签
    // 让 active-email 的投影跟着落到 42。
    useTabWorkspace.getState().openTab('email', 42, '邮件 42')
    useActiveEmail.setState({ activeInternalId: 42 })
  })
  afterEach(() => {
    useTabWorkspace.setState({ tabs: [], active: MAIN_SLOT })
  })

  test('悬停：出提示，表情不变', () => {
    allowMotion()
    render(<ChatModalFab />)
    const before = lastFace()
    expect(screen.queryByRole('tooltip')).toBeNull()

    // HoverTip 的 hover 态挂在包住头像的 wrapper 上。
    const wrapper = document.querySelector('.chat-fab-avatar')?.parentElement
    expect(wrapper).not.toBeNull()
    fireEvent.mouseEnter(wrapper as Element)

    // 键位来自键位表、按平台显示，不写死在文案里。
    expect(screen.getByRole('tooltip').textContent).toBe(
      `chat.fab.label${shortcutDisplay('openAiPanel')}`
    )
    expect(lastFace()).toEqual(before)

    fireEvent.mouseLeave(wrapper as Element)
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(lastFace()).toEqual(before)
  })

  test('指针移动只动眼睛的朝向，不换表情', () => {
    allowMotion()
    render(<ChatModalFab />)
    const before = lastFace()
    fireEvent.pointerMove(window, { clientX: window.innerWidth, clientY: 10 })
    const right = lastFace()
    expect(right.id).toBe(before.id)
    expect(right.gaze.yaw).toBeGreaterThan(before.gaze.yaw)
  })

  test('放大走 group-hover 类（无 JS hover 态，故 hover 不可能驱动第二条表情路径）', () => {
    render(<ChatModalFab />)
    const shell = document.querySelector('.chat-fab-avatar')
    expect(shell?.getAttribute('class')).toMatch(/group-hover:scale-110/)
    // 按钮提供 group 上下文，否则 group-hover 是死类。
    expect(shell?.closest('button')?.getAttribute('class')).toMatch(/(?:^|\s)group(?:\s|$)/)
  })

  test('无正文 / modal 已展开时不渲染（旧行为不因换 tooltip 而变）', () => {
    useActiveEmail.setState({ activeInternalId: null })
    const { container } = render(<ChatModalFab />)
    expect(container.innerHTML).toBe('')
    expect(document.querySelector('.chat-fab-avatar')).toBeNull()

    cleanup()
    useActiveEmail.setState({ activeInternalId: 42 })
    useAIChatPanel.setState({ visible: true })
    render(<ChatModalFab />)
    expect(document.querySelector('.chat-fab-avatar')).toBeNull()
  })

  test('09-02：激活的是主标签（没有对象标签）→ 不渲染，哪怕 activeInternalId 还在', () => {
    useTabWorkspace.getState().activateMain()
    useActiveEmail.setState({ activeInternalId: 42 })
    render(<ChatModalFab />)
    expect(document.querySelector('.chat-fab-avatar')).toBeNull()
  })
})

describe('ChatFabAvatar — 上传图回落', () => {
  const image: AssistantIdentity = {
    name: null,
    avatar: { type: 'image', data: 'data:image/webp;base64,AAAA' }
  }

  test('渲染静态 img、不渲染 bot 头像，圆角跟批 Z 的容器口径同源（不是正圆）', () => {
    primeAssistantIdentity(image)
    render(<ChatFabAvatar />)
    const img = screen.getByTestId('chat-fab-avatar-image') as HTMLImageElement
    expect(img.getAttribute('src')).toBe('data:image/webp;base64,AAAA')
    expect(document.querySelector('[data-bot-avatar]')).toBeNull()

    // 🔴 圆角不是自己拍的数：它由 `AVATAR_SHELL_RADIUS_RATIO` 派生，换尺寸不会各调各的。
    const radius = Number.parseFloat(img.style.borderRadius)
    expect(radius).toBeCloseTo(FAB_IMAGE_RADIUS_PX, 6)
    expect(radius).toBeCloseTo(Number.parseFloat(img.style.width) * AVATAR_SHELL_RADIUS_RATIO, 6)
    // 不是正圆（rounded-full 会是 9999px / 50%），也没胀出头像盒。
    expect(radius).toBeLessThan(Number.parseFloat(img.style.width) / 2)
    expect(Number.parseFloat(img.style.width)).toBeLessThan(FAB_AVATAR_PX)
  })
})

describe('ChatFabAvatar — 动画档', () => {
  test.each([
    [true, 'true'],
    [false, 'false']
  ])('允许动效 = %s 时，头像在动 = %s', (motion, animated) => {
    if (motion) allowMotion()
    render(<ChatFabAvatar />)
    expect(botFace()?.getAttribute('data-bot-animated')).toBe(animated)
  })
})
