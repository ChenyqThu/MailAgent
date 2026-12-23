// 成员设置的骨架：头像那一行（右侧是启用、「未保存」、保存）固定在顶部，下面是无框分区。
// 立即生效的启用和「立即运行」在成员顶部条（TeamMemberBar）。
//
// 每个成员的表单以 SectionMap（Partial）声明自己有哪些区，没有的区整段不渲染。
// 运行记录归团队页记录列，配置页只管「它该怎么干活」。
import { Fragment, useContext } from 'react'
import { useTranslation } from 'react-i18next'

import { Section } from '@shared/components/settings/parts/Section'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { StatefulButton, type StatefulButtonState } from '@shared/components/ui/stateful-button'
import { Switch } from '@shared/components/ui/switch'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { cn } from '@shared/lib/cn'
import { SettingsChromeContext } from './chrome'
import { TextButton } from './controls'
import type { SettingsForm } from './settingsDraft'

// 渲染顺序（模块私有：component 文件不导出非组件值，保 react-refresh 边界）。
const SECTION_ORDER = [
  'instructions',
  'model',
  'when',
  'capabilities',
  'policy',
  'specific',
  'danger'
] as const

/** identity 不是分区，放在头像那一行；policy 自带几个小节，不再套标题。 */
export type SectionId = 'identity' | (typeof SECTION_ORDER)[number]

// 和设置页的正文同宽。
const COLUMN = 'mx-auto w-full max-w-[var(--page-w-text)] px-4 sm:px-6'

// 不含没有 data-state 的 [role="dialog"]：停靠在右侧的助手对话也是这个角色，常开着。
const OPEN_DIALOG = '[aria-modal="true"], [role="dialog"][data-state="open"]'

export type SectionMap = Partial<Record<SectionId, React.ReactNode>>

export function SettingsScaffold({
  title,
  subtitle,
  banner,
  error,
  enable,
  save,
  draft,
  sections
}: {
  title: string
  subtitle?: string
  /** 头像行下面的一段说明（网页版只读、新建提示等），可缺省。 */
  banner?: React.ReactNode
  /** 保存、删除等请求失败的原因，跟着头像行固定在顶部，不随内容滚走。某个字段没通过校验不走这里，
   *  显示在那个字段下面（useFieldError）。 */
  error?: string | null
  /** 随保存生效的启用开关（新建、预处理）。拨动即生效的在成员顶部条，不在这里。 */
  enable?: {
    on: boolean
    onChange: (v: boolean) => void
    disabled?: boolean
  }
  save: { state: StatefulButtonState; onSave: () => void; disabled?: boolean; label?: string }
  /** 表单的草稿状态：「未保存」标记和恢复提示。 */
  draft?: Pick<SettingsForm<object>, 'isDirty' | 'notice' | 'restoreHeld' | 'discard'>
  sections: SectionMap
}): React.ReactElement {
  const { t } = useTranslation()
  // 嵌在团队页成员详情里时，名字和角色已由成员顶部条负责，这里不再出标题。
  const { embedded } = useContext(SettingsChromeContext)
  const saveLabel = save.label ?? t('agents.config.save')
  const saveDisabled = save.disabled || save.state === 'loading'
  useKeymapShortcut(
    'agentsSave',
    (event) => {
      // 弹窗盖在上面，或焦点在自己接 ⌘S 的区域（身份文档）里时让位。
      if (event.defaultPrevented || document.querySelector(OPEN_DIALOG) !== null) return false
      if (
        event.target instanceof Element &&
        event.target.closest('[role="dialog"], [data-own-save]')
      )
        return false
      event.preventDefault()
      save.onSave()
      return true
    },
    { enabled: draft?.isDirty === true && !saveDisabled }
  )
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
      <header className="sticky top-0 z-10 border-b border-[var(--hairline)] bg-ink-1">
        <div className={cn(COLUMN, 'flex flex-col gap-3 py-3')}>
          {!embedded && (
            <div>
              <h2 className="truncate text-lead font-semibold text-ink-fg">{title}</h2>
              {subtitle && <p className="truncate text-aux text-ink-fg-2">{subtitle}</p>}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="min-w-[220px] flex-1">{sections.identity}</div>
            <div className="ml-auto flex shrink-0 items-center gap-3">
              {enable && (
                <label className="flex items-center gap-2 text-aux text-ink-fg-2">
                  <span>
                    {t('palette.commands.agentEnable')}
                    <span className="ml-1.5">{t('agentSettings.takesEffectOnSave')}</span>
                  </span>
                  <Switch
                    checked={enable.on}
                    aria-label={t('agents.config.enable')}
                    disabled={enable.disabled}
                    onCheckedChange={enable.onChange}
                  />
                </label>
              )}
              {draft?.isDirty && (
                <span className="shrink-0 text-aux text-ink-fg-2" data-settings-unsaved>
                  {t('agentSettings.unsaved')}
                </span>
              )}
              <HoverTip asChild shortcut="agentsSave">
                <StatefulButton
                  type="button"
                  onClick={save.onSave}
                  disabled={saveDisabled}
                  state={save.state}
                  successText={t('agentSettings.saveDone')}
                >
                  {saveLabel}
                </StatefulButton>
              </HoverTip>
            </div>
          </div>
          {error && (
            <p role="alert" className="break-words text-aux text-fail">
              {error}
            </p>
          )}
          {draft?.notice && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-x-3 gap-y-1 text-aux text-ink-fg-2"
            >
              <span>
                {t(
                  draft.notice === 'restored'
                    ? 'agentSettings.draftRestored'
                    : 'agentSettings.draftConflict'
                )}
              </span>
              {draft.notice === 'conflict' && (
                <TextButton onClick={draft.restoreHeld}>
                  {t('agentSettings.restoreAnyway')}
                </TextButton>
              )}
              <TextButton onClick={draft.discard}>{t('agentSettings.discardDraft')}</TextButton>
            </div>
          )}
        </div>
      </header>

      <div className={cn(COLUMN, 'pt-4')}>
        {banner && <div className="mb-5 text-aux text-ink-fg-2">{banner}</div>}
        {SECTION_ORDER.filter((id) => sections[id] != null).map((id) =>
          id === 'policy' ? (
            <Fragment key={id}>{sections[id]}</Fragment>
          ) : (
            <section key={id} aria-label={t(`agentSettings.section.${id}`)}>
              <Section title={t(`agentSettings.section.${id}`)}>{sections[id]}</Section>
            </section>
          )
        )}
      </div>
    </div>
  )
}

/** 只能看、不能改的一段：注入的身份文档、内置能力、默认提示词。 */
export function ReadonlyNote({
  title,
  children
}: {
  title?: string
  children: React.ReactNode
}): React.ReactElement {
  return (
    <div className="py-2.5">
      {title && <div className="text-body text-ink-fg">{title}</div>}
      <div className="text-aux text-ink-fg-2">{children}</div>
    </div>
  )
}

/** 内建成员在「能碰什么」区位置的一句话（design §8.2：比留一堆灰掉的开关诚实）。 */
export function BuiltinToolsNote(): React.ReactElement {
  const { t } = useTranslation()
  return <ReadonlyNote>{t('agentSettings.builtinToolsNote')}</ReadonlyNote>
}
