// 设置 · 通用与外观。外观类偏好只存在本机，改了立即生效。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useMailApi } from '@shared/hooks/useMailApi'
import { exportDiagnostics } from '@shared/components/command/appActions'
import {
  useAppearance,
  type AccentId,
  type BodyFont,
  type SurfaceStyle,
  type ThemeMode,
  BODY_FONT_SIZE_MIN,
  BODY_FONT_SIZE_MAX,
  BODY_LINE_HEIGHT_MIN,
  BODY_LINE_HEIGHT_MAX
} from '@shared/state/appearance'
import { MAX_TABS_MAX, MAX_TABS_MIN, useTabWorkspace } from '@shared/state/tab-workspace'
import { SUPPORTED_LOCALES, type Locale } from '@shared/i18n'
import { caps } from '@shared/lib/caps'
import { cn } from '@shared/lib/cn'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'
import { Check, DownloadIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Kbd } from '@shared/components/ui/Kbd'
import { Switch } from '@shared/components/ui/switch'
import { useFeedbackStore } from '@shared/state/feedback'

import { AI_TAB_ANCHOR_SCROLL_MT } from '../aiTabAnchors'
import { AppIconPicker } from '../parts/AppIconPicker'
import { PageHeader } from '../parts/PageHeader'
import { Row } from '../parts/Row'
import { Section } from '../parts/Section'
import { settingsTabLabelKey } from '../settingsTabMeta'

/** 色板圆点。和 tokens.css 里各强调色的 --c-accent 同值：那边每次只有一个强调色生效，
 *  读不到其他几个，只能在这里写一份，有测试对着 tokens.css 核对。 */
/* eslint-disable mailagent/no-raw-hex */
const ACCENT_SWATCHES: readonly { id: AccentId; dark: string; light: string }[] = [
  { id: 'coral', dark: '#F2925C', light: '#BE4E18' },
  { id: 'cobalt', dark: '#7EADFF', light: '#345FB2' },
  { id: 'teal', dark: '#37C7AE', light: '#00755F' },
  { id: 'rose', dark: '#F188AF', light: '#9E3A64' },
  { id: 'slate', dark: '#9EB0C4', light: '#52657A' },
  { id: 'olive', dark: '#A3B96C', light: '#596C17' },
  { id: 'amber', dark: '#DFA03C', light: '#865901' },
  { id: 'emerald', dark: '#69C67F', light: '#007531' },
  { id: 'violet', dark: '#BB99F6', light: '#714CA6' }
]
/* eslint-enable mailagent/no-raw-hex */

const ROW_LINES = 'divide-y divide-[var(--hairline)]'

interface ThemeRow {
  value: ThemeMode
  labelKey: string
  metaKey: string
  rightKey?: string
}

const THEME_ROWS: ThemeRow[] = [
  {
    value: 'system',
    labelKey: 'settings.theme.system',
    metaKey: 'settings.general.theme.systemMeta',
    rightKey: 'settings.general.theme.recommended'
  },
  {
    value: 'dark',
    labelKey: 'settings.theme.dark',
    metaKey: 'settings.general.theme.darkMeta'
  },
  {
    value: 'light',
    labelKey: 'settings.theme.light',
    metaKey: 'settings.general.theme.lightMeta'
  }
]

interface LocaleRow {
  value: Locale
  labelKey: string
  metaKey: string
  code: string
}

const LOCALE_ROWS: LocaleRow[] = [
  {
    value: 'zh-CN',
    labelKey: 'settings.general.language.zh',
    metaKey: 'settings.general.language.zhMeta',
    code: 'zh-CN'
  },
  {
    value: 'en-US',
    labelKey: 'settings.general.language.en',
    metaKey: 'settings.general.language.enMeta',
    code: 'en-US'
  }
]

interface SurfaceRow {
  value: SurfaceStyle
  labelKey: string
  metaKey: string
}

const SURFACE_ROWS: SurfaceRow[] = [
  {
    value: 'frosted',
    labelKey: 'surface.frosted',
    metaKey: 'settings.general.surface.frostedMeta'
  },
  {
    value: 'solid',
    labelKey: 'surface.solid',
    metaKey: 'settings.general.surface.solidMeta'
  }
]

interface BodyFontRow {
  value: BodyFont
  labelKey: string
  metaKey: string
}

const BODY_FONT_ROWS: BodyFontRow[] = [
  {
    value: 'system',
    labelKey: 'settings.general.bodyText.font.system',
    metaKey: 'settings.general.bodyText.font.systemMeta'
  },
  {
    value: 'serif',
    labelKey: 'settings.general.bodyText.font.serif',
    metaKey: 'settings.general.bodyText.font.serifMeta'
  },
  {
    value: 'mono',
    labelKey: 'settings.general.bodyText.font.mono',
    metaKey: 'settings.general.bodyText.font.monoMeta'
  }
]

/** 字号、行距、标签上限的 − 值 + 控件。 */
function Stepper({
  label,
  meta,
  display,
  onDec,
  onInc,
  canDec,
  canInc
}: {
  label: string
  meta: React.ReactNode
  display: string
  onDec: () => void
  onInc: () => void
  canDec: boolean
  canInc: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  // 视觉 28px，伪元素把点击范围扩到 40px；两个按钮间的 gap-3 让扩展区刚好相接。
  const btn = 'relative size-7 px-0 after:absolute after:-inset-1.5 after:content-[""]'
  return (
    <Row label={label} helper={meta}>
      <div className="inline-flex items-center gap-3">
        <Button
          variant="secondary"
          size="sm"
          aria-label={t('settings.general.stepper.decreaseNamed', { label })}
          onClick={onDec}
          disabled={!canDec}
          className={btn}
        >
          −
        </Button>
        <span aria-live="polite" className="w-14 text-center text-aux tabular-nums text-ink-fg">
          {display}
        </span>
        <Button
          variant="secondary"
          size="sm"
          aria-label={t('settings.general.stepper.increaseNamed', { label })}
          onClick={onInc}
          disabled={!canInc}
          className={btn}
        >
          +
        </Button>
      </div>
    </Row>
  )
}

/** 单选圆点，尺寸同 ui/radio-group。 */
function Rad({ selected }: { selected: boolean }): React.ReactElement {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex size-3.5 shrink-0 items-center justify-center rounded-full',
        'border-[1.5px] transition-colors duration-fast',
        selected ? 'border-coral' : 'border-ink-fg-3'
      )}
    >
      {selected ? <span className="size-1.5 rounded-full bg-coral/100" /> : null}
    </span>
  )
}

/** 强调色色块。选中时外面描一圈同色，中间打勾；用 outline 是为了让焦点框还能显示。 */
function Swatch({
  hex,
  selected,
  label,
  onSelect
}: {
  hex: string
  selected: boolean
  label: string
  onSelect: () => void
}): React.ReactElement {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={label}
      tabIndex={selected ? 0 : -1}
      onClick={onSelect}
      className={cn(
        'relative size-7 cursor-pointer rounded-full',
        'transition-transform duration-fast ease-standard hover:scale-105',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70'
      )}
      style={{
        backgroundColor: hex,
        // 用色块自己的颜色而不是 --c-accent：点下去的当帧就是对的颜色。
        ...(selected ? { outline: `2px solid ${hex}`, outlineOffset: 2 } : null)
      }}
    >
      {selected ? (
        <Check
          size={14}
          strokeWidth={3}
          className="absolute inset-0 m-auto text-accent-fg"
          aria-hidden="true"
        />
      ) : null}
    </button>
  )
}

interface RadioRowProps {
  selected: boolean
  label: React.ReactNode
  meta: React.ReactNode
  right?: React.ReactNode
  onSelect: () => void
}

/** 整行可点的单选项。悬停和焦点底色用伪元素向两侧探出 8px，文字仍和小节标题左对齐。 */
function RadioRow({ selected, label, meta, right, onSelect }: RadioRowProps): React.ReactElement {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      tabIndex={selected ? 0 : -1}
      onClick={onSelect}
      className={cn(
        'relative isolate flex w-full cursor-pointer items-center gap-3 py-2.5 text-left',
        'before:absolute before:-inset-x-2 before:inset-y-0 before:-z-10 before:rounded-[var(--r-ctl)]',
        'before:transition-colors before:duration-fast hover:before:bg-ink-fg/[0.04]',
        'focus-visible:outline-none focus-visible:before:ring-2 focus-visible:before:ring-coral/70'
      )}
    >
      <Rad selected={selected} />
      <div className="min-w-0 flex-1">
        <div className="text-body text-ink-fg">{label}</div>
        <div className="text-aux text-ink-fg-2">{meta}</div>
      </div>
      {right ? <span className="shrink-0 text-aux text-ink-fg-2">{right}</span> : null}
    </button>
  )
}

/** 一组设置下面的说明。和上面的行放在同一个容器里，中间不画分隔线。 */
function Note({ children }: { children: React.ReactNode }): React.ReactElement {
  return <p className="pt-2 text-aux text-ink-fg-2">{children}</p>
}

/** Roving-tabindex 方向键导航 (WAI-ARIA radiogroup 键盘模式)。返回挂到
 *  `role="radiogroup"` 容器 onKeyDown 的处理器: ←↑=上一个 / →↓=下一个
 *  (循环 wrap), Home/End=首/尾。移动时同时 onSelect(next) + 把 DOM 焦点
 *  移到新选中的 `[role="radio"]`。其它键不拦截。 */
function makeRovingKeyDown<T>(
  values: readonly T[],
  current: T,
  onSelect: (value: T) => void
): (e: React.KeyboardEvent<HTMLDivElement>) => void {
  return (e) => {
    if (values.length === 0) return
    const currentIdx = values.indexOf(current)
    // 选中值不在数组里时, 把方向键起点视作首项 (-1 → prev=末 / next=首)。
    const base = currentIdx < 0 ? 0 : currentIdx
    let nextIdx: number
    switch (e.key) {
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIdx = (base - 1 + values.length) % values.length
        break
      case 'ArrowRight':
      case 'ArrowDown':
        nextIdx = (base + 1) % values.length
        break
      case 'Home':
        nextIdx = 0
        break
      case 'End':
        nextIdx = values.length - 1
        break
      default:
        return
    }
    e.preventDefault()
    const nextValue = values[nextIdx]
    if (nextValue !== current) onSelect(nextValue)
    const radios = e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')
    radios[nextIdx]?.focus()
  }
}

export function GeneralTab(): React.ReactElement {
  const { t, i18n } = useTranslation()
  const themeMode = useAppearance((s) => s.themeMode)
  const setThemeMode = useAppearance((s) => s.setThemeMode)
  const resolvedTheme = useAppearance((s) => s.resolvedTheme)
  const accent = useAppearance((s) => s.accent)
  const setAccent = useAppearance((s) => s.setAccent)
  const surface = useAppearance((s) => s.surface)
  const setSurface = useAppearance((s) => s.setSurface)
  const bodyFont = useAppearance((s) => s.bodyFont)
  const setBodyFont = useAppearance((s) => s.setBodyFont)
  const bodyFontSize = useAppearance((s) => s.bodyFontSize)
  const setBodyFontSize = useAppearance((s) => s.setBodyFontSize)
  const bodyLineHeight = useAppearance((s) => s.bodyLineHeight)
  const setBodyLineHeight = useAppearance((s) => s.setBodyLineHeight)
  const composeLineHeight = useAppearance((s) => s.composeLineHeight)
  const setComposeLineHeight = useAppearance((s) => s.setComposeLineHeight)
  const emailOpenInNewTab = useTabWorkspace((s) => s.emailOpenInNewTab)
  const setEmailOpenInNewTab = useTabWorkspace((s) => s.setEmailOpenInNewTab)
  const maxTabs = useTabWorkspace((s) => s.maxTabs)
  const setMaxTabs = useTabWorkspace((s) => s.setMaxTabs)

  const currentLocale: Locale = (SUPPORTED_LOCALES as readonly string[]).includes(i18n.language)
    ? (i18n.language as Locale)
    : 'zh-CN'

  function handleLocaleChange(next: Locale): void {
    void i18n.changeLanguage(next)
  }

  // 各 radiogroup 的取值数组 (派生自模块级静态常量, 故空依赖 memo —
  // 避免每次按键重新分配)。供 makeRovingKeyDown 计算 prev/next。
  const accentValues = React.useMemo(() => ACCENT_SWATCHES.map((a) => a.id), [])
  const localeValues = React.useMemo(() => LOCALE_ROWS.map((r) => r.value), [])
  const themeValues = React.useMemo(() => THEME_ROWS.map((r) => r.value), [])
  const surfaceValues = React.useMemo(() => SURFACE_ROWS.map((r) => r.value), [])
  const bodyFontValues = React.useMemo(() => BODY_FONT_ROWS.map((r) => r.value), [])

  // ── 诊断 (E4 §4.2) — 导出诊断包。仅 Electron 本地 AdminApi 实现 exportDiagnostics
  //    (远程 HTTP 实现不提供该可选方法), 故按方法存在性决定是否渲染诊断区。
  const mailApi = useMailApi()
  const canExportDiagnostics = typeof mailApi.admin.exportDiagnostics === 'function'
  const [exportingDiagnostics, setExportingDiagnostics] = React.useState(false)
  // task 08-27 P4a — 反馈弹窗里「附上诊断包」那一项的默认值（同一个包、同一处偏好）。
  const attachDiagnosticsDefault = useFeedbackStore((s) => s.attachDiagnosticsDefault)
  const setAttachDiagnosticsDefault = useFeedbackStore((s) => s.setAttachDiagnosticsDefault)

  async function handleExportDiagnostics(): Promise<void> {
    if (!mailApi.admin.exportDiagnostics) return
    setExportingDiagnostics(true)
    try {
      await exportDiagnostics(mailApi, t)
    } finally {
      setExportingDiagnostics(false)
    }
  }

  return (
    <>
      <PageHeader
        title={t(settingsTabLabelKey('general'))}
        description={t('settings.general.page.intro')}
      />

      <Section
        title={t('settings.accent', { defaultValue: '强调色' })}
        meta={t('settings.general.accent.meta', { defaultValue: '9 prebuilt' })}
      >
        <div className="py-2.5">
          <div
            role="radiogroup"
            aria-label={t('settings.accent', { defaultValue: '强调色' })}
            onKeyDown={makeRovingKeyDown(accentValues, accent, setAccent)}
            className="flex flex-wrap gap-x-1 gap-y-3 pt-1"
          >
            {ACCENT_SWATCHES.map(({ id, [resolvedTheme]: hex }) => {
              const selected = id === accent
              const label = t(`settings.general.accent.names.${id}`)
              return (
                <div key={id} className="flex min-w-12 flex-col items-center gap-2">
                  <Swatch
                    hex={hex}
                    selected={selected}
                    label={label}
                    onSelect={() => setAccent(id)}
                  />
                  <span className={cn('text-aux', selected ? 'text-ink-fg' : 'text-ink-fg-2')}>
                    {label}
                  </span>
                </div>
              )
            })}
          </div>
          <Note>
            {t('settings.general.accent.note', {
              defaultValue:
                '同步至灵动岛通知边框、收件列表选中条、AI 起草按钮、批量栏徽章。每次切换都会广播到 ping-island 桥接。'
            })}
          </Note>
        </div>
      </Section>

      {caps.appIcon ? (
        <Section title={t('settings.general.appIcon.title')}>
          <AppIconPicker />
        </Section>
      ) : null}

      <Section
        title={t('settings.general.language.title', { defaultValue: '语言' })}
        meta={<Kbd shortcut="toggleLocale" />}
      >
        <div>
          <div
            role="radiogroup"
            aria-label={t('settings.general.language.title', { defaultValue: '语言' })}
            onKeyDown={makeRovingKeyDown(localeValues, currentLocale, handleLocaleChange)}
            className={ROW_LINES}
          >
            {LOCALE_ROWS.map(({ value, labelKey, metaKey, code }) => (
              <RadioRow
                key={value}
                selected={value === currentLocale}
                label={t(labelKey, { defaultValue: value })}
                meta={t(metaKey, { defaultValue: '' })}
                right={<span className="font-mono text-meta">{code}</span>}
                onSelect={() => handleLocaleChange(value)}
              />
            ))}
          </div>
          <Note>
            {t('settings.general.language.note', {
              defaultValue:
                '列表头 (MAILBOXES · AI FIELDS · ATTACHMENTS) 保持英文等宽体,与正文字号/密度无关。'
            })}
          </Note>
        </div>
      </Section>

      <Section title={t('settings.general.theme.title', { defaultValue: '主题' })}>
        <div
          role="radiogroup"
          aria-label={t('settings.general.theme.title', { defaultValue: '主题' })}
          onKeyDown={makeRovingKeyDown(themeValues, themeMode, setThemeMode)}
          className={ROW_LINES}
        >
          {THEME_ROWS.map(({ value, labelKey, metaKey, rightKey }) => (
            <RadioRow
              key={value}
              selected={value === themeMode}
              label={t(labelKey, { defaultValue: value })}
              meta={t(metaKey, { defaultValue: '' })}
              right={rightKey ? t(rightKey, { defaultValue: 'recommended' }) : undefined}
              onSelect={() => setThemeMode(value)}
            />
          ))}
        </div>
      </Section>

      <Section
        title={t('settings.general.surface.title', { defaultValue: '界面材质' })}
        meta={t('settings.general.surface.meta', { defaultValue: '3 styles' })}
      >
        <div
          role="radiogroup"
          aria-label={t('settings.general.surface.title', { defaultValue: '界面材质' })}
          onKeyDown={makeRovingKeyDown(surfaceValues, surface, setSurface)}
          className={ROW_LINES}
        >
          {SURFACE_ROWS.map(({ value, labelKey, metaKey }) => (
            <RadioRow
              key={value}
              selected={value === surface}
              label={t(labelKey, { defaultValue: value })}
              meta={t(metaKey, { defaultValue: '' })}
              onSelect={() => setSurface(value)}
            />
          ))}
        </div>
      </Section>

      {/* 字体、字号、行间距注入邮件正文的 iframe（--ma-body-*）；撰写行距作用于撰写框，
          并内联进发出的 HTML。 */}
      <Section
        title={t('settings.general.bodyText.title', { defaultValue: '正文外观' })}
        meta={t('settings.general.bodyText.meta', { defaultValue: '仅邮件正文' })}
      >
        <div>
          <div className={ROW_LINES}>
            {/* radiogroup 只包字体选项，下面的 Stepper 不在里面。 */}
            <div
              role="radiogroup"
              aria-label={t('settings.general.bodyText.font.label')}
              onKeyDown={makeRovingKeyDown(bodyFontValues, bodyFont, setBodyFont)}
              className={ROW_LINES}
            >
              {BODY_FONT_ROWS.map(({ value, labelKey, metaKey }) => (
                <RadioRow
                  key={value}
                  selected={value === bodyFont}
                  label={t(labelKey, { defaultValue: value })}
                  meta={t(metaKey, { defaultValue: '' })}
                  onSelect={() => setBodyFont(value)}
                />
              ))}
            </div>
            <Stepper
              label={t('settings.general.bodyText.size.label', { defaultValue: '字号' })}
              meta={t('settings.general.bodyText.size.meta', { defaultValue: '正文文字大小' })}
              display={`${bodyFontSize}px`}
              onDec={() => setBodyFontSize(bodyFontSize - 1)}
              onInc={() => setBodyFontSize(bodyFontSize + 1)}
              canDec={bodyFontSize > BODY_FONT_SIZE_MIN}
              canInc={bodyFontSize < BODY_FONT_SIZE_MAX}
            />
            <Stepper
              label={t('settings.general.bodyText.lineHeight.label', { defaultValue: '行间距' })}
              meta={t('settings.general.bodyText.lineHeight.meta', {
                defaultValue: '行与行的垂直间距'
              })}
              display={bodyLineHeight.toFixed(2)}
              onDec={() => setBodyLineHeight(Math.round((bodyLineHeight - 0.05) * 100) / 100)}
              onInc={() => setBodyLineHeight(Math.round((bodyLineHeight + 0.05) * 100) / 100)}
              canDec={bodyLineHeight > BODY_LINE_HEIGHT_MIN + 1e-6}
              canInc={bodyLineHeight < BODY_LINE_HEIGHT_MAX - 1e-6}
            />
            {/* 撰写行距 —— 与上面的阅读行间距是两个独立维度: 这一档同时决定撰写框的
              行距和发出去的邮件里内联的 line-height (收件人看到的就是它)。 */}
            <Stepper
              label={t('settings.general.bodyText.composeLineHeight.label', {
                defaultValue: '撰写行距'
              })}
              meta={t('settings.general.bodyText.composeLineHeight.meta', {
                defaultValue: '撰写框与发出邮件的行距'
              })}
              display={composeLineHeight.toFixed(2)}
              onDec={() => setComposeLineHeight(Math.round((composeLineHeight - 0.05) * 100) / 100)}
              onInc={() => setComposeLineHeight(Math.round((composeLineHeight + 0.05) * 100) / 100)}
              canDec={composeLineHeight > BODY_LINE_HEIGHT_MIN + 1e-6}
              canInc={composeLineHeight < BODY_LINE_HEIGHT_MAX - 1e-6}
            />
          </div>
          <Note>
            {t('settings.general.bodyText.note', {
              defaultValue:
                '字体、字号与行间距作用于邮件正文阅读区；撰写行距作用于撰写框，并随邮件一起发出（收件人看到的行距与你写时一致）。默认：阅读 1.15、撰写 1.5。列表、AI 字段与界面其它文字不受影响。'
            })}
          </Note>
        </div>
      </Section>

      {/* 上限只影响下一次新开标签，setMaxTabs 不追溯关闭已开的。 */}
      <Section
        id={SETTINGS_ANCHORS.tabWorkspace}
        className={AI_TAB_ANCHOR_SCROLL_MT}
        title={t('settings.general.tabWorkspace.title', { defaultValue: '标签工作区' })}
        meta={t('settings.general.tabWorkspace.meta', {
          min: MAX_TABS_MIN,
          max: MAX_TABS_MAX,
          defaultValue: `${MAX_TABS_MIN}-${MAX_TABS_MAX}`
        })}
      >
        <div>
          <div className={ROW_LINES}>
            <Row label={t('tabs.openEveryEmail')} helper={t('tabs.browseHint')}>
              <Switch
                checked={emailOpenInNewTab}
                onCheckedChange={setEmailOpenInNewTab}
                aria-label={t('tabs.openEveryEmail')}
              />
            </Row>
            <Stepper
              label={t('settings.general.tabWorkspace.limit.label', {
                defaultValue: '每个主菜单的标签上限'
              })}
              meta={t('settings.general.tabWorkspace.limit.meta', {
                defaultValue: '邮件、事项、AI 对话、资料库分开算，每个最多同时开这么多个标签'
              })}
              display={String(maxTabs)}
              onDec={() => setMaxTabs(maxTabs - 1)}
              onInc={() => setMaxTabs(maxTabs + 1)}
              canDec={maxTabs > MAX_TABS_MIN}
              canInc={maxTabs < MAX_TABS_MAX}
            />
          </div>
          <Note>{t('settings.general.tabWorkspace.note', { defaultValue: '' })}</Note>
        </div>
      </Section>

      {/* 诊断包导出只有 Electron 有，远程 web 不渲染。 */}
      {canExportDiagnostics ? (
        <Section title={t('settings.general.diagnostics.title', { defaultValue: '诊断' })}>
          <Row
            label={t('settings.general.diagnostics.export.label', { defaultValue: '导出诊断包' })}
            helper={t('settings.general.diagnostics.export.helper', {
              defaultValue:
                '打包近 7 天运行日志与脱敏配置快照，用于排查问题。生成可能需要约 1 分钟。'
            })}
          >
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleExportDiagnostics()}
              pending={exportingDiagnostics}
              pendingLabel={t('settings.general.diagnostics.export.busy', {
                defaultValue: '导出中…（约 1 分钟）'
              })}
            >
              <DownloadIcon size={14} />
              {t('settings.general.diagnostics.export.cta', { defaultValue: '导出诊断包' })}
            </Button>
          </Row>
          {/* 只决定反馈弹窗里「附上诊断包」那一项的默认值，包和上面导出的是同一个。 */}
          <Row
            label={t('settings.general.diagnostics.attachToFeedback.label')}
            helper={t('settings.general.diagnostics.attachToFeedback.helper')}
          >
            <Switch
              checked={attachDiagnosticsDefault}
              onCheckedChange={setAttachDiagnosticsDefault}
              aria-label={t('settings.general.diagnostics.attachToFeedback.label')}
            />
          </Row>
        </Section>
      ) : null}
    </>
  )
}
