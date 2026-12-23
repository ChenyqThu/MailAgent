import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { Loader2, PlusIcon, ShieldCheckIcon, Trash2 } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Chip } from '@shared/components/ui/Chip'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { Surface } from '@shared/components/ui/Surface'
import { Switch } from '@shared/components/ui/switch'
import {
  LLM_PROVIDER_HIDE_SCOPE,
  clearPrivacyMaskHits,
  updatePrivacyMaskConfig,
  useLlmProviders,
  usePrivacyMaskConfig,
  type LlmProviderSummary,
  type PrivacyBuiltinCategory,
  type PrivacyMaskConfigWire,
  type PrivacyMaskCustomRuleWire,
  type PrivacyMaskStateWire
} from '@shared/hooks/useLlmProviders'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { caps } from '@shared/lib/caps'
import { deferCommit, offerUndo, useDeferredHidden } from '@shared/lib/deferredCommit'
import { describeError } from '@shared/lib/describeError'
import { errorMessage } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'

import { previewPrivacyMask } from '../../../../ai-gateway/privacyMaskMiddleware'
import { FieldError } from '../parts/FieldError'
import { usePageDraft } from '../parts/pageDraft'
import { Row } from '../parts/Row'
import { Section } from '../parts/Section'
import { useProviderActions } from './useProviderActions'

const BUILTIN_CATEGORIES: readonly PrivacyBuiltinCategory[] = [
  'secret',
  'id_card',
  'phone',
  'email',
  'bank_card'
]

const SAMPLE_DEFAULTS: Record<string, string> = {
  secret: 'sk-ant-api03-1234567890abcdefghijklmnop',
  phone: '13800138000',
  email: 'alice.chen@example.com',
  // 两个号码都能通过校验位检查，换成随手写的数字预览里就不会被替换。
  id_card: '11010519491231002X',
  bank_card: '4111111111111111'
}

/** 还在撤销窗口里的规则删除，条目是规则 id。窗口内规则照常生效，只是不在列表里显示。 */
const PRIVACY_RULE_HIDE_SCOPE = 'privacy-mask-rule'
const PRIVACY_HITS_CLEAR_SCOPE = 'privacy-mask-hits'

type ConfigUpdate = (config: PrivacyMaskConfigWire) => PrivacyMaskConfigWire

function setBuiltinEnabled(cat: PrivacyBuiltinCategory, enabled: boolean): ConfigUpdate {
  return (config) => ({ ...config, builtIn: { ...config.builtIn, [cat]: enabled } })
}

function setRuleEnabled(id: string, enabled: boolean): ConfigUpdate {
  return (config) => ({
    ...config,
    customRules: config.customRules.map((r) => (r.id === id ? { ...r, enabled } : r))
  })
}

const TAG_RE = /^[A-Z][A-Z0-9_]{0,23}$/

/** 桌面端能不能编译这条正则。后端按 Python 语法校验，两边略有不同，所以这里只提示、不拦保存。 */
function parses(pattern: string): boolean {
  try {
    new RegExp(pattern)
    return true
  } catch {
    return false
  }
}

/** 各类字符都有的一段文字，用来试跑规则。 */
const PROBE_TEXT = 'Order No. A-1024, 2026-01-31 (paid); user_name=x@y.z "中文，测试。" /a?b=1&c=#2\nnext line'

/** 已保存的规则，发送时能不能用。用不了的话，开了脱敏的服务商会整次发送失败。
 *  `\b` 这类只匹配位置的规则能编译，要真的跑一遍才会出错。 */
function usable(rule: PrivacyMaskCustomRuleWire, sample: string): boolean {
  try {
    for (const text of [PROBE_TEXT, sample]) {
      previewPrivacyMask(text, { customRules: [{ ...rule, enabled: true }] })
    }
    return true
  } catch {
    return false
  }
}

type RuleField = 'tag' | 'pattern'

/** 后端拒绝一条规则的原因（src/agent_config/llm_providers.py 的 _validate_privacy_mask_config）。 */
const RULE_REJECTIONS: ReadonlyArray<[RegExp, string, RuleField | null]> = [
  [/nested quantifier/, 'patternUnsafe', 'pattern'],
  [/invalid regex/, 'invalidPattern', 'pattern'],
  [/empty string/, 'patternEmpty', 'pattern'],
  [/\.tag must|rule tag/, 'tagInvalid', 'tag'],
  [/at most 32/, 'tooMany', null]
]

const EMPTY_RULE = { name: '', tag: '', pattern: '' }

function AddRuleForm({ onAdded }: { onAdded: () => Promise<void> }): React.ReactElement {
  const { t } = useTranslation()
  const [adding, setAdding] = React.useState(false)
  const [draft, setDraft] = usePageDraft('privacy-mask-rule', EMPTY_RULE)
  const { name, tag, pattern } = draft
  const [failure, setFailure] = React.useState<unknown>(null)
  const ids = React.useId()

  const normalizedTag = tag.trim().toUpperCase()
  const tagOk = normalizedTag === '' || TAG_RE.test(normalizedTag)
  const canAdd = !adding && tagOk && name.trim() !== '' && pattern.trim() !== ''

  const rejection =
    failure === null
      ? undefined
      : RULE_REJECTIONS.find(([reason]) => reason.test(errorMessage(failure)))
  const described = failure === null ? null : describeError(failure, t)
  const rejectedText = !described
    ? null
    : rejection
      ? t(`settings.privacyMask.customRules.${rejection[1]}`)
      : described.message
  const rejectedField = rejection?.[2]

  const tagMessage = tagOk ? null : t('settings.privacyMask.customRules.tagInvalid')
  const patternMessage =
    failure === null && pattern.trim() !== '' && !parses(pattern.trim())
      ? t('settings.privacyMask.customRules.patternMaybeInvalid')
      : null

  function change(field: keyof typeof EMPTY_RULE) {
    return (e: React.ChangeEvent<HTMLInputElement>): void => {
      setDraft({ ...draft, [field]: e.target.value })
      setFailure(null)
    }
  }

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    if (!canAdd) return
    const rule: PrivacyMaskCustomRuleWire = {
      id: `rule_${Date.now().toString(36)}`,
      name: name.trim(),
      pattern: pattern.trim(),
      tag: normalizedTag || 'CUSTOM',
      enabled: true
    }
    setAdding(true)
    setFailure(null)
    try {
      await updatePrivacyMaskConfig((current) => ({
        ...current,
        customRules: [...current.customRules, rule]
      }))
      setDraft(EMPTY_RULE)
      await onAdded()
    } catch (error) {
      setFailure(error)
    } finally {
      setAdding(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)}>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={name}
          readOnly={adding}
          maxLength={80}
          onChange={change('name')}
          placeholder={t('settings.privacyMask.customRules.namePlaceholder')}
          aria-label={t('settings.privacyMask.customRules.namePlaceholder')}
          className="w-[140px]"
        />
        <Input
          value={tag}
          readOnly={adding}
          onChange={change('tag')}
          placeholder="INTERNAL_ID"
          aria-label={t('settings.privacyMask.customRules.tagLabel')}
          aria-invalid={tagMessage !== null || rejectedField === 'tag' || undefined}
          aria-describedby={`${ids}-tag ${ids}-rejected`}
          className="w-[120px] font-mono"
        />
        <Input
          value={pattern}
          readOnly={adding}
          maxLength={256}
          onChange={change('pattern')}
          placeholder="EMP-\d{6}"
          aria-label={t('settings.privacyMask.customRules.patternLabel')}
          aria-invalid={patternMessage !== null || rejectedField === 'pattern' || undefined}
          aria-describedby={`${ids}-pattern ${ids}-rejected`}
          className="min-w-[180px] flex-1 font-mono"
        />
        <Button type="submit" size="sm" variant="secondary" disabled={!canAdd} pending={adding}>
          <PlusIcon size={14} />
          {t('settings.privacyMask.customRules.add')}
        </Button>
      </div>
      <FieldError id={`${ids}-tag`} message={tagMessage} />
      {patternMessage && (
        <p id={`${ids}-pattern`} className="mt-1 text-aux text-warn">
          {patternMessage}
        </p>
      )}
      {rejectedText && (
        <div id={`${ids}-rejected`} role="alert" className="mt-1 text-aux text-fail">
          <p>{rejectedText}</p>
          <p className="text-ink-fg-2">{t('settings.privacyMask.customRules.rejected')}</p>
          {!rejection && described?.details && <CopyDetailsButton details={described.details} />}
        </div>
      )}
    </form>
  )
}

/** 规则现在对哪些服务商生效。脱敏按服务商开启，只看规则勾没勾会误以为已经在保护。 */
function EffectRow({
  hasRules,
  readOnly,
  state
}: {
  hasRules: boolean
  readOnly: boolean
  state: MaskedProviders
}): React.ReactElement | null {
  const { t, i18n } = useTranslation()
  const actions = useProviderActions()
  if (state.isLoading) return null
  if (state.isError) {
    return (
      <Row
        label={t('settings.privacyMask.effectUnknown')}
        helper={<span className="text-aux">{describeError(state.error, t).message}</span>}
      >
        <Button size="sm" variant="secondary" onClick={state.refetch}>
          {t('common.reload')}
        </Button>
      </Row>
    )
  }
  const { masked, unmasked } = state
  const nameOf = (p: LlmProviderSummary): string => p.displayName || p.id
  const list = (items: readonly LlmProviderSummary[]): string =>
    new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(items.map(nameOf))
  const active = masked.length > 0 && hasRules
  return (
    <div className="py-2.5">
      <Surface className="flex flex-col gap-2 text-aux">
        <p className={active ? 'text-ink-fg' : 'text-warn'}>
          {masked.length === 0
            ? t('settings.privacyMask.noneProtected')
            : hasRules
              ? t('settings.privacyMask.protectedBy', { names: list(masked) })
              : t('settings.privacyMask.noRules')}
        </p>
        {masked.length > 0 && unmasked.length > 0 && (
          <p className="text-ink-fg-2">
            {t('settings.privacyMask.unprotected', { names: list(unmasked) })}
          </p>
        )}
        {!readOnly && unmasked.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {unmasked.map((p) => (
              <Button
                key={p.id}
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => actions.enablePrivacyMask(p)}
              >
                {t('settings.privacyMask.enableFor', { name: nameOf(p) })}
              </Button>
            ))}
          </div>
        )}
      </Surface>
    </div>
  )
}

interface MaskedProviders {
  /** 已启用、也开了脱敏的服务商。 */
  masked: LlmProviderSummary[]
  /** 已启用、没开脱敏的服务商。 */
  unmasked: LlmProviderSummary[]
  isLoading: boolean
  isError: boolean
  error: unknown
  refetch: () => void
}

function useMaskedProviders(): MaskedProviders {
  const { providers, ...rest } = useLlmProviders(true)
  const deleting = useDeferredHidden(LLM_PROVIDER_HIDE_SCOPE)
  const enabled = providers.filter((p) => p.enabled && !deleting.has(p.id))
  return {
    ...rest,
    masked: enabled.filter((p) => p.privacyMaskEnabled === true),
    unmasked: enabled.filter((p) => p.privacyMaskEnabled !== true)
  }
}

export function PrivacyMaskSection(): React.ReactElement {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const isWeb = !caps.envWrite

  const query = usePrivacyMaskConfig(true)
  const config: PrivacyMaskConfigWire = React.useMemo(
    () =>
      query.data?.config ?? {
        builtIn: { secret: true, id_card: true, phone: true, email: true, bank_card: true },
        customRules: []
      },
    [query.data?.config]
  )
  // 清零还在撤销窗口里时先显示为 0。
  const clearingHits = useDeferredHidden(PRIVACY_HITS_CLEAR_SCOPE).size > 0
  const hits = (!clearingHits && query.data?.hits) || { total: 0, byCategory: [] }

  const hiddenRules = useDeferredHidden(PRIVACY_RULE_HIDE_SCOPE)
  const visibleRules = config.customRules.filter((r) => !hiddenRules.has(r.id))

  const providerState = useMaskedProviders()
  const hasRules =
    BUILTIN_CATEGORIES.some((cat) => config.builtIn[cat] !== false) ||
    config.customRules.some((r) => r.enabled)
  const protecting = query.data !== undefined && hasRules && providerState.masked.length > 0

  const [sampleInput, setSampleInput] = React.useState(
    BUILTIN_CATEGORIES.map((cat) => SAMPLE_DEFAULTS[cat]).join(' / ')
  )

  const toggle = useOptimisticMutation({
    mutationFn: ({ update }: { name: string; update: ConfigUpdate; revert?: ConfigUpdate }) =>
      updatePrivacyMaskConfig(update),
    optimistic: ({ update }) => [
      patchCache<PrivacyMaskStateWire>(qk.llm.privacyConfig(), (current) => ({
        ...current,
        config: update(current.config)
      }))
    ],
    errorTitle: ({ name }) => t('settings.toggleFailed', { name }),
    onSuccess: (_result, { name, revert }, { undo }) => {
      if (revert === undefined) return
      offerUndo({
        title: t('settings.toggledOff', { name }),
        detail: t('settings.privacyMask.builtinOffDetail'),
        undo: () => undo(() => updatePrivacyMaskConfig(revert))
      })
    }
  })

  function handleToggleBuiltin(cat: PrivacyBuiltinCategory, checked: boolean): void {
    toggle.mutate({
      name: t(`settings.privacyMask.builtin.${cat}.label`),
      update: setBuiltinEnabled(cat, checked),
      revert: checked ? undefined : setBuiltinEnabled(cat, true)
    })
  }

  function handleDeleteCustom(rule: PrivacyMaskCustomRuleWire): void {
    deferCommit({
      title: t('settings.privacyMask.customRules.deleted', { name: rule.name }),
      hide: { scope: PRIVACY_RULE_HIDE_SCOPE, ids: [rule.id] },
      commit: async () => {
        await updatePrivacyMaskConfig((current) => ({
          ...current,
          customRules: current.customRules.filter((r) => r.id !== rule.id)
        }))
        await qc.invalidateQueries({ queryKey: qk.llm.privacyConfig() })
      },
      onError: (error) =>
        toastFailure({
          title: t('settings.privacyMask.customRules.deleteFailed', { name: rule.name }),
          error,
          t
        })
    })
  }

  function handleClearHits(): void {
    deferCommit({
      title: t('settings.privacyMask.hitsCleared'),
      hide: { scope: PRIVACY_HITS_CLEAR_SCOPE, ids: ['all'] },
      commit: async () => {
        await clearPrivacyMaskHits()
        await qc.invalidateQueries({ queryKey: qk.llm.privacyConfig() })
      },
      onError: (error) =>
        toastFailure({ title: t('settings.privacyMask.hitsClearFailed'), error, t })
    })
  }

  const previewOutput = React.useMemo(
    () =>
      previewPrivacyMask(sampleInput, {
        ...config,
        customRules: config.customRules.filter((rule) => usable(rule, sampleInput))
      }),
    [sampleInput, config]
  )

  return (
    <Section
      meta={
        <span className="inline-flex items-center gap-1.5 tabular-nums">
          <ShieldCheckIcon
            size={14}
            active={false}
            className={protecting ? 'text-ink-fg' : 'text-ink-fg-3'}
          />
          {query.data && t('settings.privacyMask.hitsTotal', { count: hits.total })}
        </span>
      }
    >
      {query.data && <EffectRow hasRules={hasRules} readOnly={isWeb} state={providerState} />}
      {query.isPending ? (
        <Row label={t('settings.privacyMask.loading')}>
          <Loader2 className="size-4 animate-spin text-ink-fg-2" />
        </Row>
      ) : query.isError ? (
        <Row
          label={t('settings.privacyMask.loadFailed')}
          helper={<span className="text-aux">{describeError(query.error, t).message}</span>}
        >
          <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
            {t('common.reload')}
          </Button>
        </Row>
      ) : (
        <>
          {BUILTIN_CATEGORIES.map((cat) => (
            <Row
              key={cat}
              label={t(`settings.privacyMask.builtin.${cat}.label`)}
              helper={t(`settings.privacyMask.builtin.${cat}.helper`)}
            >
              <Switch
                checked={config.builtIn[cat] !== false}
                disabled={isWeb}
                onCheckedChange={(checked) => handleToggleBuiltin(cat, checked)}
                aria-label={t(`settings.privacyMask.builtin.${cat}.label`)}
              />
            </Row>
          ))}

          <Row
            label={t('settings.privacyMask.customRules.title')}
            helper={t('settings.privacyMask.customRules.helper')}
          >
            <span className="text-aux tabular-nums text-ink-fg-2">{visibleRules.length}</span>
          </Row>

          <div className="flex flex-col gap-2.5 py-2.5">
            {visibleRules.length > 0 && (
              <div className="divide-y divide-[var(--hairline)] border-b border-[var(--hairline)]">
                {visibleRules.map((rule) => (
                  <div key={rule.id} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-body text-ink-fg">{rule.name}</span>
                        <Chip className="font-mono">{rule.tag}</Chip>
                      </div>
                      <div className="truncate font-mono text-meta text-ink-fg-2">
                        {rule.pattern}
                      </div>
                      {rule.enabled && !usable(rule, sampleInput) && (
                        <p className="text-aux text-fail">
                          {t('settings.privacyMask.customRules.blocksSending')}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={rule.enabled}
                        disabled={isWeb}
                        onCheckedChange={(checked) =>
                          toggle.mutate({
                            name: rule.name,
                            update: setRuleEnabled(rule.id, checked)
                          })
                        }
                        aria-label={rule.name}
                      />
                      {!isWeb && (
                        <HoverTip
                          asChild
                          text={t('settings.privacyMask.customRules.deleteAria', {
                            name: rule.name
                          })}
                        >
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => handleDeleteCustom(rule)}
                            aria-label={t('settings.privacyMask.customRules.deleteAria', {
                              name: rule.name
                            })}
                            className="size-7 px-0 text-ink-fg-2 hover:text-fail"
                          >
                            <Trash2 aria-hidden />
                          </Button>
                        </HoverTip>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {!isWeb && (
              <AddRuleForm
                onAdded={() => qc.invalidateQueries({ queryKey: qk.llm.privacyConfig() })}
              />
            )}
          </div>

          <div className="flex flex-col gap-2 py-2.5">
            <div className="text-body text-ink-fg">{t('settings.privacyMask.preview.title')}</div>
            <Input
              value={sampleInput}
              aria-label={t('settings.privacyMask.preview.title')}
              onChange={(e) => setSampleInput(e.target.value)}
              className="font-mono"
            />
            <Surface className="break-all font-mono text-aux text-ink-fg-1">{previewOutput}</Surface>
          </div>

          <Row
            label={t('settings.privacyMask.hits.title')}
            helper={
              hits.byCategory.length === 0
                ? t('settings.privacyMask.hits.empty')
                : hits.byCategory
                    .map((item) => {
                      // 自定义规则的类别就是用户起的标签，没有对应的译文。
                      const name = (BUILTIN_CATEGORIES as readonly string[]).includes(item.category)
                        ? t(`settings.privacyMask.builtin.${item.category}.label`)
                        : item.category
                      return t('settings.privacyMask.hits.item', { name, count: item.count })
                    })
                    .join(' · ')
            }
          >
            <Button
              size="sm"
              variant="secondary"
              disabled={isWeb || hits.total === 0}
              onClick={handleClearHits}
            >
              {t('settings.privacyMask.hits.clear')}
            </Button>
          </Row>
        </>
      )}
    </Section>
  )
}
