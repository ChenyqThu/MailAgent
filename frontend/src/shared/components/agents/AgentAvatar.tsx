import { useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'

import type { AgentAvatarBot, AgentAvatarConfig } from '@shared/api/types'
import { cn } from '@shared/lib/cn'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { BotAvatar } from '@shared/bot-avatar/BotAvatar'
import { useBotAvatarTheme } from '@shared/bot-avatar/useBotAvatarTheme'
import { COLORS } from '@shared/bot-avatar/colors'
import { BOT_AVATAR_EXPRESSIONS } from '@shared/bot-avatar/looks'
import { BOT_AVATAR_SHAPES } from '@shared/bot-avatar/shapes'
import type { BotColor, BotLook, BotStyle } from '@shared/bot-avatar/types'
import { isAgentAvatarImage, resolveAgentAvatar } from './agentAvatarIdentity'
import { avatarShellClass } from './avatarShell'
import { fileToAvatarImage, type AvatarImageFailure } from './avatarImage'

export function AgentAvatar({
  agentId,
  config,
  size = 40,
  title,
  className,
  animated = false
}: {
  agentId: string
  config?: AgentAvatarConfig | null
  size?: number
  title?: string
  className?: string
  /** 默认静态 —— 列表位点不许动画，动画位点显式声明。动画时眼睛跟随指针。 */
  animated?: boolean
}): React.ReactElement {
  const look = useMemo(() => resolveAgentAvatar(agentId, config), [agentId, config])
  // 上传态：圆角方形外壳里放图片，object-cover 兜住非正方源（客户端已裁成正方，这里是防
  // 手改库/未来放宽比例的最后一道）。所有消费点都走本组件，故一处即全局。
  if (isAgentAvatarImage(config)) {
    return (
      <span
        className={cn(avatarShellClass(size), className)}
        style={{ width: size, height: size }}
        title={title}
      >
        <img
          src={config.data}
          alt={title ?? ''}
          width={size}
          height={size}
          draggable={false}
          className="h-full w-full object-cover"
        />
      </span>
    )
  }
  return (
    <BotAvatar
      look={look}
      size={size}
      title={title}
      className={className}
      animated={animated}
      mouseInteractive={animated}
    />
  )
}

// ─── 编辑器 ─────────────────────────────────────────────────────────────────
// 结构：顶栏 Bot/上传 两 tab + 右侧画法切换和「重置」（写 null 回派生态）；Bot tab = 一行现成
// 形象，「自定义」展开后是形状、颜色、表情三个网格；上传 tab = fileToAvatarImage 管线 + 4 错误码。

const PRESETS: readonly { id: string; look: Required<Omit<BotLook, 'style'>> }[] = [
  { id: 'blueCircle', look: { shape: 'circle', color: 'blue', expression: 'neutral' } },
  { id: 'greenSquare', look: { shape: 'squircle', color: 'green', expression: 'neutral' } },
  { id: 'purpleGhost', look: { shape: 'ghost', color: 'purple', expression: 'neutral' } },
  { id: 'tealCloud', look: { shape: 'cloud', color: 'teal', expression: 'neutral' } },
  { id: 'yellowHexagon', look: { shape: 'hexagon', color: 'yellow', expression: 'neutral' } },
  { id: 'redTriangle', look: { shape: 'triangle', color: 'red', expression: 'neutral' } },
  { id: 'pinkOctopus', look: { shape: 'octopus', color: 'pink', expression: 'surprised' } },
  { id: 'orangePebble', look: { shape: 'pebble', color: 'orange', expression: 'happy' } }
]

/** 色块的展示顺序。词表自己的顺序参与默认外观的派生，不能为了好看去改 */
const SWATCHES: readonly BotColor[] = [
  'blue',
  'purple',
  'pink',
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'brown',
  'gray',
  'white'
]

function BotOption({
  name,
  selected,
  look,
  size = 30,
  onPick
}: {
  name: string
  selected: boolean
  look: BotLook
  size?: number
  onPick: () => void
}): React.ReactElement {
  return (
    <HoverTip asChild text={name}>
      <button
        type="button"
        aria-label={name}
        aria-pressed={selected}
        onClick={onPick}
        className={cn(
          'grid h-10 w-10 place-items-center rounded-[var(--r-ctl)] transition-colors duration-fast motion-reduce:transition-none',
          selected ? 'bg-ink-fg/10' : 'hover:bg-ink-fg/5'
        )}
      >
        <BotAvatar look={look} size={size} />
      </button>
    </HoverTip>
  )
}

function BotLookEditor({
  look,
  custom,
  onEdit
}: {
  look: AgentAvatarBot
  /** 当前头像是自己搭的，不是八个现成形象之一 */
  custom: boolean
  onEdit: (patch: Partial<BotLook>) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  const theme = useBotAvatarTheme()
  const regionId = useId()
  const [open, setOpen] = useState(false)
  const expression = look.expression ?? 'neutral'
  const rowLabel = cn('self-start text-ink-fg-3', metaCls, 'leading-10')

  return (
    <div>
      <div className="flex items-start gap-2">
        <div
          role="group"
          aria-label={t('agents.avatar.presets')}
          className="flex min-w-0 flex-1 flex-wrap gap-0.5"
          data-testid="avatar-preset-row"
        >
          {PRESETS.map((preset) => (
            <BotOption
              key={preset.id}
              name={t(`agents.avatar.presetNames.${preset.id}`)}
              selected={isPreset(look, preset.look)}
              look={{ ...preset.look, style: look.style }}
              onPick={() => onEdit(preset.look)}
            />
          ))}
        </div>
        <button
          type="button"
          data-testid="avatar-customize"
          aria-expanded={open}
          aria-controls={regionId}
          onClick={() => setOpen((prev) => !prev)}
          className={cn(
            'mt-1 inline-flex h-8 shrink-0 items-center gap-1 rounded-[var(--r-ctl)] px-2.5 font-medium text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg-1 motion-reduce:transition-none',
            metaCls
          )}
        >
          {custom ? t('agents.avatar.customized') : t('agents.avatar.customize')}
          <CollapseChevron expanded={open} />
        </button>
      </div>

      <CollapsibleRegion
        id={regionId}
        expanded={open}
        unmountOnExit
        bodyClassName="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 px-1 pb-1 pt-3"
      >
        <span className={rowLabel}>{t('agents.avatar.shape')}</span>
        <div
          role="group"
          aria-label={t('agents.avatar.shape')}
          className="grid grid-cols-[repeat(auto-fill,40px)] gap-0.5 sm:max-w-[292px]"
          data-testid="avatar-shape-grid"
        >
          {BOT_AVATAR_SHAPES.map((shape) => (
            <BotOption
              key={shape}
              name={t(`agents.avatar.shapeNames.${shape}`)}
              selected={look.shape === shape}
              look={{ ...look, shape }}
              size={26}
              onPick={() => onEdit({ shape })}
            />
          ))}
        </div>

        <span className={rowLabel}>{t('agents.avatar.color')}</span>
        <div
          role="group"
          aria-label={t('agents.avatar.color')}
          className="flex min-h-10 flex-wrap items-center gap-1 pl-1.5"
          data-testid="avatar-color-grid"
        >
          {SWATCHES.map((color) => {
            const name = t(`agents.avatar.colorNames.${color}`)
            return (
              <HoverTip key={color} asChild text={name}>
                <button
                  type="button"
                  aria-label={name}
                  aria-pressed={look.color === color}
                  onClick={() => onEdit({ color })}
                  className="grid h-7 w-7 place-items-center rounded-full"
                >
                  <span
                    aria-hidden
                    className={cn(
                      'h-5 w-5 rounded-full border border-ink-border-soft',
                      look.color === color && 'ring-2 ring-ink-fg-2 ring-offset-2 ring-offset-ink-1'
                    )}
                    style={{ background: COLORS[color][theme] }}
                  />
                </button>
              </HoverTip>
            )
          })}
        </div>

        <span className={rowLabel}>{t('agents.avatar.expression')}</span>
        <div
          role="group"
          aria-label={t('agents.avatar.expression')}
          className="flex flex-wrap gap-0.5"
          data-testid="avatar-expression-grid"
        >
          {BOT_AVATAR_EXPRESSIONS.map((id) => (
            <BotOption
              key={id}
              name={t(`agents.avatar.expressionNames.${id}`)}
              selected={expression === id}
              look={{ ...look, expression: id }}
              onPick={() => onEdit({ expression: id })}
            />
          ))}
        </div>
      </CollapsibleRegion>
    </div>
  )
}

function isPreset(look: BotLook, preset: BotLook): boolean {
  return (
    look.shape === preset.shape &&
    look.color === preset.color &&
    (look.expression ?? 'neutral') === preset.expression
  )
}

export function AgentAvatarEditor({
  agentId,
  value,
  onChange
}: {
  agentId: string
  value?: AgentAvatarConfig | null
  onChange: (value: AgentAvatarConfig | null) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploadErr, setUploadErr] = useState<AvatarImageFailure | null>(null)
  const [uploading, setUploading] = useState(false)
  const uploaded = isAgentAvatarImage(value)
  // 初始 tab 跟当前身份走：上传图落上传 tab，其余（bot/legacy/null）落 Bot tab。
  const [tab, setTab] = useState<'bot' | 'upload'>(uploaded ? 'upload' : 'bot')

  // 上传态下 resolve 落到 id 派生基底 —— 切到 Bot tab 显示派生基底，
  // 点任一候选 = 隐式切回 bot 身份并丢弃图片，故不单设「移除图片」钮。
  const resolved = resolveAgentAvatar(agentId, value)

  // 任何一次落值都清掉上一次上传的报错：否则「原图超过 10MB」之后点任一候选，
  // 头像明明已经换了，红字还留在原地 —— 看起来像这次操作也失败了。
  const emit = (next: AgentAvatarConfig | null): void => {
    setUploadErr(null)
    onChange(next)
  }
  const edit = (patch: Partial<BotLook>): void => emit({ ...resolved, ...patch })

  const onPick = (file: File | undefined): void => {
    if (!file) return
    setUploadErr(null)
    setUploading(true)
    void fileToAvatarImage(file)
      .then((result) => {
        if (result.ok) emit(result.avatar)
        else setUploadErr(result.reason)
      })
      .finally(() => setUploading(false))
  }

  const tabClass = (active: boolean): string =>
    cn(
      'h-7 rounded-md px-2.5 text-meta font-medium transition-colors duration-fast motion-reduce:transition-none',
      active ? 'bg-ink-3 text-ink-fg-1' : 'text-ink-fg-2 hover:text-ink-fg-1'
    )

  return (
    <div className="flex flex-col gap-3 rounded-[var(--r-ctl)] border border-ink-border-soft bg-ink-1/45 p-3 [--bot-avatar-eye:rgb(var(--ink-1))]">
      <div className="flex items-center gap-1">
        <button
          type="button"
          data-testid="avatar-tab-bot"
          aria-pressed={tab === 'bot'}
          onClick={() => setTab('bot')}
          className={tabClass(tab === 'bot')}
        >
          {t('agents.avatar.tabBot')}
        </button>
        <button
          type="button"
          data-testid="avatar-tab-upload"
          aria-pressed={tab === 'upload'}
          onClick={() => setTab('upload')}
          className={tabClass(tab === 'upload')}
        >
          {t('agents.avatar.tabUpload')}
        </button>
        <div className="flex-1" />
        {tab === 'bot' && (
          <SegmentedControl<BotStyle>
            value={resolved.style ?? 'flat'}
            onChange={(style) => edit({ style })}
            ariaLabel={t('agents.avatar.style')}
            options={[
              { value: 'flat', label: t('agents.avatar.styleNames.flat') },
              { value: 'plush', label: t('agents.avatar.styleNames.plush') }
            ]}
          />
        )}
        {/* 重置 = 写 null 回派生态 */}
        <button
          type="button"
          data-testid="avatar-reset"
          onClick={() => emit(null)}
          className="h-7 shrink-0 rounded-md px-2.5 text-meta font-medium text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg-1 motion-reduce:transition-none"
        >
          {t('agents.avatar.reset')}
        </button>
      </div>

      {tab === 'bot' ? (
        <BotLookEditor
          look={resolved}
          custom={value?.type === 'bot' && !PRESETS.some((p) => isPreset(resolved, p.look))}
          onEdit={edit}
        />
      ) : (
        <>
          <div className="flex items-center gap-3">
            <AgentAvatar agentId={agentId} config={value} size={48} />
            {/* 有意不 truncate：上传态那句是「怎么换回去」的唯一提示，宁可折成两行也不要截断。 */}
            <div className={cn('min-w-0 flex-1 text-ink-fg-2', metaCls)}>
              {uploaded ? t('agents.avatar.uploaded') : t('agents.avatar.uploadHint')}
            </div>
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
              className={cn(
                'h-8 shrink-0 rounded-md border border-ink-border px-3 font-medium text-ink-fg-1 transition-colors duration-fast hover:bg-ink-3 disabled:opacity-50 motion-reduce:transition-none',
                metaCls
              )}
            >
              {uploading ? t('agents.avatar.uploading') : t('agents.avatar.upload')}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              data-testid="avatar-upload-input"
              onChange={(e) => {
                onPick(e.target.files?.[0])
                // 同一张图连选两次也要触发 change（否则第二次静默无反应）。
                e.target.value = ''
              }}
            />
          </div>

          {uploadErr && (
            <div className={cn('text-fail', metaCls)} role="alert">
              {t(`agents.avatar.uploadErr.${uploadErr}`)}
            </div>
          )}
        </>
      )}
    </div>
  )
}

// ─── 抽屉统一身份头部（0804 dogfood 3b/3d/3e）────────────────────────────────
// 五个 agent 抽屉（custom + report/search/preprocess/project_progress 四个预设）共用的
// 「头像 + 名称」并排头部。默认**只**渲染这一行（头像编辑器折叠）—— 编辑器整块常驻会把
// 抽屉首屏吃掉大半（3b）。点「更换」展开 AgentAvatarEditor（Bot/上传 tab + 重置）。
//
// 名称语义按抽屉现状分两态：给了 onNameChange = 可编辑输入框（custom / search，它们本来
// 就有 title 字段）；省略 = 只读展示（三个预设单例行没有可编辑名称，保存 patch 只带 avatar）。
export function AgentIdentityHeader({
  agentId,
  value,
  onChange,
  name,
  onNameChange,
  namePlaceholder,
  meta
}: {
  agentId: string
  value?: AgentAvatarConfig | null
  /** null = 重置回派生态（编辑器「重置」按钮），抽屉侧照常入 patch（avatar: null）。 */
  onChange: (value: AgentAvatarConfig | null) => void
  name: string
  /** 省略 = 该抽屉没有可编辑名称 → 右侧只读展示 name。 */
  onNameChange?: (value: string) => void
  namePlaceholder?: string
  /** 名称下的一行元信息（模型 / 排程摘要等）。只放现成的事实，缺省就不占位。 */
  meta?: React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  const [editing, setEditing] = useState(false)

  return (
    <div className="flex flex-col gap-2.5">
      {/* 头像与名字紧邻成一组身份（「更换」是对头像的动作，靠右收在行尾，不再插在两者
          中间把名字推离头像）。56px 基线：hero 头要能一眼看出这是「谁」。 */}
      <div className="flex items-center gap-3">
        {/* 编辑时它就是预览，动起来 */}
        <AgentAvatar agentId={agentId} config={value} size={56} animated={editing} />
        <div className="min-w-0 flex-1">
          {onNameChange ? (
            <input
              type="text"
              value={name}
              placeholder={namePlaceholder}
              onChange={(e) => onNameChange(e.target.value)}
              className="w-full rounded-[var(--r-ctl)] border border-transparent bg-transparent px-2 py-1 text-[16px] font-semibold text-ink-fg transition-colors duration-fast hover:border-ink-border-soft hover:bg-ink-1/40 motion-reduce:transition-none"
            />
          ) : (
            // px-2 与可编辑态输入框的内边距对齐：两态下名字的左边缘落在同一条竖线上。
            <div className="truncate px-2 text-[16px] font-semibold text-ink-fg">{name}</div>
          )}
          {meta && <div className="mt-1 truncate px-2 text-[11.5px] text-ink-fg-3">{meta}</div>}
        </div>
        <button
          type="button"
          aria-expanded={editing}
          onClick={() => setEditing((prev) => !prev)}
          className={cn(
            'h-8 shrink-0 rounded-[var(--r-ctl)] border border-ink-border px-3 font-medium text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg-1 motion-reduce:transition-none',
            metaCls
          )}
        >
          {editing ? t('agents.avatar.collapse') : t('agents.avatar.change')}
        </button>
      </div>

      {editing && <AgentAvatarEditor agentId={agentId} value={value} onChange={onChange} />}
    </div>
  )
}
