import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { AgentAvatarBot, AgentAvatarConfig } from '@shared/api/types'
import { AssistantMark } from '@shared/agent-activity'
import type { AssistantState } from '@shared/agent-activity/types'
import { cn } from '@shared/lib/cn'
import { FieldError } from '@shared/components/settings/parts/FieldError'
import { Fold } from './settings/controls'
import { Button } from '@shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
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
// 现成形象一行，「自定义」展开后是形状、颜色、表情三个网格，下面是各状态的样子；
// 底部上传图片（fileToAvatarImage 管线 + 4 错误码）和「恢复自动配的头像」（写 null 回派生态）。

/** 和 agent-activity 的八个状态一一对应，按做事的先后排。 */
const MARK_STATES: readonly AssistantState[] = [
  'resting',
  'checking',
  'running',
  'drafting',
  'waiting',
  'done',
  'stuck',
  'error'
]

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

/** 形状、颜色、表情三个网格。 */
function BotLookGrids({
  look,
  onEdit
}: {
  look: AgentAvatarBot
  onEdit: (patch: Partial<BotLook>) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const theme = useBotAvatarTheme()
  const expression = look.expression ?? 'neutral'
  const rowLabel = 'self-start text-aux leading-10 text-ink-fg-2'

  return (
    <>
      <span className={rowLabel}>{t('agents.avatar.shape')}</span>
      <div
        role="group"
        aria-label={t('agents.avatar.shape')}
        className="grid grid-cols-[repeat(auto-fill,40px)] gap-0.5"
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
    </>
  )
}

function isPreset(look: BotLook, preset: BotLook): boolean {
  return (
    look.shape === preset.shape &&
    look.color === preset.color &&
    (look.expression ?? 'neutral') === preset.expression
  )
}

/** 换头像弹窗的正文和底部按钮。选了就写进表单草稿，随表单保存。 */
export function AgentAvatarEditor({
  agentId,
  value,
  onChange,
  onDone
}: {
  agentId: string
  value?: AgentAvatarConfig | null
  onChange: (value: AgentAvatarConfig | null) => void
  onDone: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploadErr, setUploadErr] = useState<AvatarImageFailure | null>(null)
  const [uploading, setUploading] = useState(false)
  const uploaded = isAgentAvatarImage(value)

  // 上传态下 resolve 落到 id 派生基底，点任一候选就是换回 bot 身份并丢弃图片，
  // 故不单设「移除图片」钮。
  const resolved = resolveAgentAvatar(agentId, value)
  const custom = value?.type === 'bot' && !PRESETS.some((p) => isPreset(resolved, p.look))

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

  return (
    <>
      <div className="scrollbar-thin -mx-1 min-h-0 overflow-y-auto px-1">
        <div className="flex items-center gap-5 pb-4 pt-1">
          <AgentAvatar agentId={agentId} config={value} size={72} animated />
          <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
            <SegmentedControl<BotStyle>
              value={resolved.style ?? 'flat'}
              onChange={(style) => edit({ style })}
              ariaLabel={t('agents.avatar.style')}
              options={[
                { value: 'flat', label: t('agents.avatar.styleNames.flat') },
                { value: 'plush', label: t('agents.avatar.styleNames.plush') }
              ]}
            />
            <div
              role="group"
              aria-label={t('agents.avatar.presets')}
              className="flex flex-wrap gap-0.5"
              data-testid="avatar-preset-row"
            >
              {PRESETS.map((preset) => (
                <BotOption
                  key={preset.id}
                  name={t(`agents.avatar.presetNames.${preset.id}`)}
                  selected={!uploaded && isPreset(resolved, preset.look)}
                  look={{ ...preset.look, style: resolved.style }}
                  onPick={() => edit(preset.look)}
                />
              ))}
            </div>
          </div>
        </div>

        <Fold
          testId="avatar-customize"
          className="border-t border-[var(--hairline)]"
          label={custom ? t('agents.avatar.customized') : t('agents.avatar.customize')}
          defaultOpen={false}
          bodyClassName="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 pb-3 pl-5"
        >
          <BotLookGrids look={resolved} onEdit={edit} />
        </Fold>

        {/* 上传的图片没有表情和动作，这一节只对 bot 形象成立。 */}
        {!uploaded && (
          <Fold
            testId="avatar-states"
            className="border-t border-[var(--hairline)]"
            label={t('agents.avatar.states')}
            defaultOpen
            bodyClassName="grid grid-cols-4 gap-y-3 pb-3 pt-1"
          >
            {MARK_STATES.map((state) => (
              <div key={state} className="flex flex-col items-center gap-1.5">
                <AssistantMark look={resolved} state={state} size={40} still />
                <span aria-hidden className="text-aux text-ink-fg-2">
                  {t(`agentActivity.markState.${state}`)}
                </span>
              </div>
            ))}
          </Fold>
        )}
      </div>

      <div>
        <p className="mb-2 text-aux text-ink-fg-2">
          {uploaded ? t('agents.avatar.uploaded') : t('agents.avatar.uploadHint')}
        </p>
        {uploadErr && (
          <p className="mb-2 text-aux text-fail" role="alert">
            {t(`agents.avatar.uploadErr.${uploadErr}`)}
          </p>
        )}
        <DialogFooter className="flex-wrap">
          <Button
            type="button"
            variant="ghost"
            pending={uploading}
            pendingLabel={t('agents.avatar.uploading')}
            onClick={() => fileRef.current?.click()}
          >
            {t('agents.avatar.upload')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            data-testid="avatar-reset"
            onClick={() => emit(null)}
          >
            {t('agents.avatar.reset')}
          </Button>
          <Button type="button" className="ml-auto" onClick={onDone}>
            {t('agents.avatar.done')}
          </Button>
        </DialogFooter>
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
    </>
  )
}

// ─── 设置页的头像和名字 ──────────────────────────────────────────────────────
// 名称分两态：给了 onNameChange = 可编辑输入框（通用、自定义、搜索）；省略 = 只读展示
// （其余内置成员没有可编辑名称，保存 patch 只带 avatar）。
export function AgentIdentityHeader({
  agentId,
  value,
  onChange,
  name,
  onNameChange,
  namePlaceholder,
  nameField,
  meta
}: {
  agentId: string
  value?: AgentAvatarConfig | null
  /** null = 恢复自动配的头像，照常入 patch（avatar: null）。 */
  onChange: (value: AgentAvatarConfig | null) => void
  name: string
  onNameChange?: (value: string) => void
  namePlaceholder?: string
  /** 名称没通过校验时的错误，以及供滚动定位的 id。 */
  nameField?: { id: string; error: string | undefined }
  /** 名称下的一行元信息（模型 / 起跑方式等）。只放现成的事实，缺省就不占位。 */
  meta?: React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false)
  const errorId = `${nameField?.id}-error`

  return (
    <div className="flex items-center gap-4">
      <HoverTip asChild text={t('agents.avatar.change')}>
        <button
          type="button"
          aria-label={t('agents.avatar.change')}
          aria-haspopup="dialog"
          onClick={() => setEditing(true)}
          className="grid shrink-0 place-items-center rounded-[var(--r-ctl)] p-1.5 transition-colors duration-fast ease-standard hover:bg-ink-fg/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
        >
          <AgentAvatar agentId={agentId} config={value} size={48} />
        </button>
      </HoverTip>
      <div id={nameField?.id} className="min-w-0 flex-1">
        {onNameChange ? (
          <Input
            type="text"
            value={name}
            placeholder={namePlaceholder}
            aria-label={t('agents.avatar.nameLabel')}
            aria-invalid={nameField?.error ? true : undefined}
            aria-describedby={nameField?.error ? errorId : undefined}
            onChange={(e) => onNameChange(e.target.value)}
            className="text-body"
          />
        ) : (
          <div className="truncate text-lead font-semibold text-ink-fg">{name}</div>
        )}
        <FieldError id={errorId} message={nameField?.error ?? null} />
        {meta && <div className="mt-1 truncate text-aux text-ink-fg-2">{meta}</div>}
      </div>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent
          dismiss="free"
          className="max-h-[85vh] max-w-[560px] grid-rows-[auto_minmax(0,1fr)_auto] [--bot-avatar-eye:rgb(var(--ink-1))]"
        >
          <DialogHeader>
            <DialogTitle>{name.trim() || t('agents.avatar.label')}</DialogTitle>
            <DialogDescription>{t('agents.avatar.hint')}</DialogDescription>
          </DialogHeader>
          <AgentAvatarEditor
            agentId={agentId}
            value={value}
            onChange={onChange}
            onDone={() => setEditing(false)}
          />
        </DialogContent>
      </Dialog>
    </div>
  )
}
