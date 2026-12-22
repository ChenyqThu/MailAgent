// Sprint 19 Todo 2 — markdown 渲染层换 Vercel Streamdown.
//
// 之前是自写 regex + DOMPurify + auto-balance preprocess (150 LOC), 不
// 支持 nested list / table / triple ``` / single * italic, 也不处理流式
// unterminated block 视觉跳动. 调研结论 (docs/chat-markdown-streaming-
// research.md): Streamdown v2.5 — Vercel 2026 业界 de facto, drop-in
// 替代 react-markdown, 内置 GFM + unterminated block styling + rehype-
// harden + Tailwind typography + 代码块自带复制按钮.
//
// 调用方零改动: 两处用 site (MessageList.tsx:260 邮件草稿 read-only
// preview + MessageList.tsx:733 chat AssistantBubble) props 接口
// `{ text: string }` 不变.
//
// 命名沿用 TranslatedBody 是因为重命名/搬位置会牵连一连串 import,
// 收益不大; 等下次清理 chat 渲染层时再统一.
//
// 不加 plugin (code / math / mermaid / cjk): 邮件 + chat 场景一期都
// 不需要 — Streamdown 核心已自带 shiki 代码高亮 + mermaid lazy chunk
// (chunk 内置见 node_modules/streamdown/dist/), plugin 包是给定制
// theme / 离线 lang pack 用的增强项. 想加后续 `import code from
// '@streamdown/code'` 再传 plugins 即可.

import {
  memo,
  useEffect,
  useMemo,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode
} from 'react'
import { useTranslation } from 'react-i18next'
import { Streamdown, type Components, type StreamdownTranslations, type UrlTransform } from 'streamdown'
// Streamdown 的 caret + 控件样式需要它的 keyframes/样式。一次性全局引入 (Vite 去重)。
import 'streamdown/styles.css'

import {
  AlluviumRevealLedger,
  createAlluviumMarkdownComponents,
  splitStreamingMarkdownBlocks
} from '@shared/assistant/components/alluviumStream'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { Globe } from '@shared/components/icons'
import { HoverTip } from '@shared/components/ui/HoverTip'

interface Props {
  text: string
  /** True = 消息仍在流式输出。驱动 Streamdown 的 `isAnimating` + streaming 模式,
   *  定稿后切 static 让历史消息走稳定的整段渲染。省略 / false = 静态完整渲染。 */
  streaming?: boolean
  /** 链接 / 图片地址的改写钩子（Streamdown 的 `urlTransform`）。省略 = Streamdown 自己那份
   *  （只做协议白名单）。chat 用它把 gateway 的**根相对**图片地址补成绝对地址 —— 打包态
   *  renderer 是 `file://`，`/api/...` 会解析成 `file:///api/...` 而裂图。 */
  urlTransform?: UrlTransform
  /** Optional handler to open http(s) links inside MailAgent's built-in browser. */
  onOpenLinkInBrowser?: (url: string) => void
}

type AnchorProps = ComponentPropsWithoutRef<'a'> & {
  node?: unknown
  children?: ReactNode
}

const HTTP_LINK_RE = /^https?:\/\//i

// Streamdown defaultTranslations 是英文; UI 是中文环境就 override 复制
// / 下载 / 全屏 等 UI 字符串. 这里 hardcode 中文不接 i18next 是因为这套
// 19 个 string 跟应用其他文案语义独立 (是 markdown 控件 chrome, 不是
// 业务文案), 接 i18next 反而引入 zh-CN / en-US 两边各加 19 个 key 的
// 维护开销而无用户可见收益 (Streamdown 控件中文已能正确表达).
const STREAMDOWN_ZH_TRANSLATIONS: Partial<StreamdownTranslations> = {
  copyCode: '复制',
  copied: '已复制',
  copyLink: '复制链接',
  copyTable: '复制表格',
  copyTableAsCsv: '复制为 CSV',
  copyTableAsMarkdown: '复制为 Markdown',
  copyTableAsTsv: '复制为 TSV',
  downloadDiagram: '下载图表',
  downloadDiagramAsMmd: '下载 .mmd',
  downloadDiagramAsPng: '下载 PNG',
  downloadDiagramAsSvg: '下载 SVG',
  downloadFile: '下载',
  downloadImage: '下载图片',
  downloadTable: '下载表格',
  downloadTableAsCsv: '下载为 CSV',
  downloadTableAsMarkdown: '下载为 Markdown',
  viewFullscreen: '全屏查看',
  exitFullscreen: '退出全屏',
  externalLinkWarning: '即将打开外部链接',
  openExternalLink: '打开外部链接',
  openLink: '打开链接',
  imageNotAvailable: '图片不可用',
  close: '关闭',
  mermaidFormatMmd: 'Mermaid 源码',
  mermaidFormatPng: 'PNG',
  mermaidFormatSvg: 'SVG',
  tableFormatCsv: 'CSV',
  tableFormatMarkdown: 'Markdown',
  tableFormatTsv: 'TSV'
}

interface SettledMarkdownBlockProps {
  block: string
  urlTransform?: UrlTransform
  components?: Components
}

const SettledMarkdownBlock = memo(function SettledMarkdownBlock({
  block,
  urlTransform,
  components
}: SettledMarkdownBlockProps): React.ReactElement {
  return (
    <div className="alluvium-settled-block">
      <Streamdown
        mode="static"
        parseIncompleteMarkdown
        isAnimating={false}
        translations={STREAMDOWN_ZH_TRANSLATIONS}
        urlTransform={urlTransform}
        components={components}
      >
        {block}
      </Streamdown>
    </div>
  )
})

export function TranslatedBody({
  text,
  streaming = false,
  urlTransform,
  onOpenLinkInBrowser
}: Props): React.ReactElement {
  const { t } = useTranslation()
  const browserLabel = t('chat.inspector.openInBuiltInBrowser')
  const reduceMotion = useReducedMotion()
  const [ledger] = useState(() => new AlluviumRevealLedger())

  useEffect(() => {
    if (!streaming) {
      ledger.reset()
    }
  }, [streaming, ledger])

  const components = useMemo<Components | undefined>(() => {
    if (!onOpenLinkInBrowser) return undefined
    const AnchorWithBrowser = ({
      children,
      className,
      href,
      node: _node,
      target,
      rel,
      ...rest
    }: AnchorProps): React.ReactElement => {
      const canOpenInline = typeof href === 'string' && HTTP_LINK_RE.test(href)
      return (
        <span className="inline">
          <a
            {...rest}
            href={href}
            target={target ?? '_blank'}
            rel={rel ?? 'noopener noreferrer'}
            className={
              className
                ? `wrap-anywhere font-medium underline ${className}`
                : 'wrap-anywhere font-medium underline'
            }
          >
            {children}
          </a>
          {canOpenInline && (
            <HoverTip text={browserLabel} asChild>
              <button
                type="button"
                aria-label={browserLabel}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  onOpenLinkInBrowser(href)
                }}
                className="ml-1 inline-flex size-5 items-center justify-center rounded align-middle text-ink-fg-3 transition-colors duration-fast hover:bg-ink-3 hover:text-coral"
              >
                <Globe size={12} strokeWidth={1.75} />
              </button>
            </HoverTip>
          )}
        </span>
      )
    }
    return { a: AnchorWithBrowser }
  }, [browserLabel, onOpenLinkInBrowser])

  const split = useMemo(
    () => (streaming ? splitStreamingMarkdownBlocks(text) : null),
    [streaming, text]
  )
  const activeBlockIndex = split ? split.settledBlocks.length : 0

  const alluviumComponents = useMemo<Components | undefined>(
    () =>
      streaming
        ? createAlluviumMarkdownComponents(components, ledger, activeBlockIndex, reduceMotion)
        : undefined,
    [streaming, components, ledger, activeBlockIndex, reduceMotion]
  )

  if (!streaming || !split) {
    return (
      <div className="mail-body break-words">
        <Streamdown
          mode="static"
          parseIncompleteMarkdown
          isAnimating={false}
          translations={STREAMDOWN_ZH_TRANSLATIONS}
          urlTransform={urlTransform}
          components={components}
        >
          {text}
        </Streamdown>
      </div>
    )
  }

  const { settledBlocks, activeBlock } = split

  return (
    <div className="mail-body break-words space-y-4">
      {settledBlocks.map((block, index) => (
        <SettledMarkdownBlock
          key={index}
          block={block}
          urlTransform={urlTransform}
          components={components}
        />
      ))}
      {(activeBlock.length > 0 || settledBlocks.length === 0) && (
        <Streamdown
          key={`active-${settledBlocks.length}-${reduceMotion ? 'reduced' : 'animated'}`}
          mode="streaming"
          parseIncompleteMarkdown
          isAnimating
          translations={STREAMDOWN_ZH_TRANSLATIONS}
          urlTransform={urlTransform}
          components={alluviumComponents}
        >
          {activeBlock}
        </Streamdown>
      )}
    </div>
  )
}
