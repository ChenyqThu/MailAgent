import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2, Plus, ShieldCheck, Trash2 } from 'lucide-react'

import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { Switch } from '@shared/components/ui/switch'
import {
  clearPrivacyMaskHits,
  updatePrivacyMaskConfig,
  usePrivacyMaskConfig,
  type PrivacyBuiltinCategory,
  type PrivacyMaskConfigWire,
  type PrivacyMaskCustomRuleWire,
  type PrivacyMaskStateWire
} from '@shared/hooks/useLlmProviders'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { deferCommit, useDeferredHidden } from '@shared/lib/deferredCommit'
import { errorMessage } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastError, toastSuccess } from '@shared/state/toast'

import { Row } from '../parts/Row'
import { Section } from '../parts/Section'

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
  email: 'alice.chen@example.com'
}

/** 还在撤销窗口里的规则删除，条目是规则 id。窗口内规则照常生效，只是不在列表里显示。 */
const PRIVACY_RULE_HIDE_SCOPE = 'privacy-mask-rule'

type ConfigUpdate = (config: PrivacyMaskConfigWire) => PrivacyMaskConfigWire

function setRuleEnabled(id: string, enabled: boolean): ConfigUpdate {
  return (config) => ({
    ...config,
    customRules: config.customRules.map((r) => (r.id === id ? { ...r, enabled } : r))
  })
}

function previewMaskLocal(input: string, config: PrivacyMaskConfigWire): string {
  if (!input) return ''
  let out = input
  let seq = 1
  const maskMatch = (tag: string, re: RegExp): void => {
    out = out.replace(re, () => `[[PII_${tag}_${seq++}]]`)
  }
  if (config.builtIn.secret) {
    maskMatch(
      'SECRET',
      /\b(?:sk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{16,}|mak_[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16})\b/g
    )
  }
  if (config.builtIn.email) {
    maskMatch('EMAIL', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)
  }
  if (config.builtIn.phone) {
    maskMatch('PHONE', /(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d{9}(?!\d)/g)
  }
  for (const rule of config.customRules) {
    if (!rule.enabled || !rule.pattern) continue
    try {
      const re = new RegExp(rule.pattern, 'g')
      if (re.test('')) continue
      maskMatch(rule.tag || 'CUSTOM', new RegExp(rule.pattern, 'g'))
    } catch {
      /* invalid custom regex is flagged cleanly below */
    }
  }
  return out
}

export function PrivacyMaskSection(): React.ReactElement {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const isWeb =
    (import.meta as unknown as { env?: { VITE_BUILD_TARGET?: string } }).env?.VITE_BUILD_TARGET ===
    'web'

  const query = usePrivacyMaskConfig(true)
  const config: PrivacyMaskConfigWire = React.useMemo(
    () =>
      query.data?.config ?? {
        builtIn: { secret: true, id_card: true, phone: true, email: true, bank_card: true },
        customRules: []
      },
    [query.data?.config]
  )
  const hits = query.data?.hits ?? { total: 0, byCategory: [] }

  const hiddenRules = useDeferredHidden(PRIVACY_RULE_HIDE_SCOPE)
  const visibleRules = config.customRules.filter((r) => !hiddenRules.has(r.id))

  const [adding, setAdding] = React.useState(false)
  const [clearingHits, setClearingHits] = React.useState(false)
  const [ruleName, setRuleName] = React.useState('')
  const [ruleTag, setRuleTag] = React.useState('')
  const [rulePattern, setRulePattern] = React.useState('')
  const [sampleInput, setSampleInput] = React.useState(
    `${SAMPLE_DEFAULTS.email} / ${SAMPLE_DEFAULTS.phone} / ${SAMPLE_DEFAULTS.secret}`
  )

  const toggle = useOptimisticMutation({
    mutationFn: ({ update }: { name: string; update: ConfigUpdate }) =>
      updatePrivacyMaskConfig(update),
    optimistic: ({ update }) => [
      patchCache<PrivacyMaskStateWire>(qk.llm.privacyConfig(), (current) => ({
        ...current,
        config: update(current.config)
      }))
    ],
    errorTitle: ({ name }) => t('settings.toggleFailed', { name })
  })

  function handleToggleBuiltin(cat: PrivacyBuiltinCategory, checked: boolean): void {
    toggle.mutate({
      name: t(`settings.privacyMask.builtin.${cat}.label`),
      update: (current) => ({ ...current, builtIn: { ...current.builtIn, [cat]: checked } })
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

  async function handleAddCustom(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    const name = ruleName.trim()
    const pattern = rulePattern.trim()
    const rawTag = ruleTag.trim().toUpperCase() || 'CUSTOM'
    if (!name || !pattern) return
    const nextRule: PrivacyMaskCustomRuleWire = {
      id: `rule_${Date.now().toString(36)}`,
      name,
      pattern,
      tag: rawTag,
      enabled: true
    }
    setAdding(true)
    try {
      await updatePrivacyMaskConfig((current) => ({
        ...current,
        customRules: [...current.customRules, nextRule]
      }))
      await qc.invalidateQueries({ queryKey: qk.llm.privacyConfig() })
      setRuleName('')
      setRuleTag('')
      setRulePattern('')
    } catch (err) {
      toastError(t('settings.privacyMask.saveFailed'), errorMessage(err))
    } finally {
      setAdding(false)
    }
  }

  async function handleClearHits(): Promise<void> {
    setClearingHits(true)
    try {
      await clearPrivacyMaskHits()
      await qc.invalidateQueries({ queryKey: qk.llm.privacyConfig() })
      toastSuccess(t('settings.privacyMask.hitsCleared'))
    } catch (err) {
      toastError(t('settings.privacyMask.hitsClearFailed'), errorMessage(err))
    } finally {
      setClearingHits(false)
    }
  }

  const previewOutput = React.useMemo(
    () => previewMaskLocal(sampleInput, config),
    [sampleInput, config]
  )

  return (
    <Section
      title={t('settings.privacyMask.title')}
      helper={t('settings.privacyMask.helper')}
      meta={
        <span className="inline-flex items-center gap-1.5 font-mono text-meta text-ink-fg-2">
          <ShieldCheck className="size-3.5 text-ok" />
          {hits.total}
        </span>
      }
    >
      {query.isPending ? (
        <Row label={t('settings.privacyMask.loading')}>
          <Loader2 className="size-4 animate-spin text-ink-fg-3" />
        </Row>
      ) : query.isError ? (
        <Row
          label={t('settings.privacyMask.loadFailed')}
          helper={<span className="text-fail">{errorMessage(query.error)}</span>}
        >
          <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
            {t('settings.privacyMask.retry')}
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
            <span className="font-mono text-meta text-ink-fg-2">
              {visibleRules.length}
            </span>
          </Row>

          <div className="flex flex-col gap-2.5 px-[var(--settings-tile-px,1rem)] py-3">
            {visibleRules.length > 0 && (
              <div className="divide-y divide-ink-border-soft rounded-md border border-ink-border-soft">
                {visibleRules.map((rule) => (
                  <div
                    key={rule.id}
                    className="flex items-center justify-between gap-3 px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-aux font-medium text-ink-fg">{rule.name}</span>
                        <span className="rounded bg-ink-3 px-1.5 py-0.5 font-mono text-meta text-ink-fg-2">
                          {rule.tag}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-meta text-ink-fg-3">
                        {rule.pattern}
                      </div>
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
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => handleDeleteCustom(rule)}
                          aria-label={t('settings.privacyMask.customRules.deleteAria', {
                            name: rule.name
                          })}
                        >
                          <Trash2 className="size-3.5 text-ink-fg-2 hover:text-fail" />
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {!isWeb && (
              <form
                onSubmit={(e) => void handleAddCustom(e)}
                className="flex flex-wrap items-center gap-2"
              >
                <Input
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder={t('settings.privacyMask.customRules.namePlaceholder')}
                  className="h-8 w-[140px] text-aux"
                />
                <Input
                  value={ruleTag}
                  onChange={(e) => setRuleTag(e.target.value)}
                  placeholder="INTERNAL_ID"
                  className="h-8 w-[120px] font-mono text-aux"
                />
                <Input
                  value={rulePattern}
                  onChange={(e) => setRulePattern(e.target.value)}
                  placeholder="EMP-\d{6}"
                  className="h-8 min-w-[180px] flex-1 font-mono text-aux"
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="secondary"
                  disabled={adding || !ruleName.trim() || !rulePattern.trim()}
                >
                  <Plus className="size-3.5" />
                  {t('settings.privacyMask.customRules.add')}
                </Button>
              </form>
            )}
          </div>

          <div className="flex flex-col gap-2 px-[var(--settings-tile-px,1rem)] py-3">
            <div className="text-aux font-medium text-ink-fg">
              {t('settings.privacyMask.preview.title')}
            </div>
            <Input
              value={sampleInput}
              onChange={(e) => setSampleInput(e.target.value)}
              className="h-8 font-mono text-aux"
            />
            <div className="rounded-md border border-ink-border-soft bg-ink-2 px-3 py-2 font-mono text-aux text-ink-fg-1 break-all">
              {previewOutput}
            </div>
          </div>

          <Row
            label={t('settings.privacyMask.hits.title')}
            helper={
              hits.byCategory.length === 0
                ? t('settings.privacyMask.hits.empty')
                : hits.byCategory.map((item) => `${item.category}: ${item.count}`).join(' · ')
            }
          >
            <Button
              size="sm"
              variant="outline"
              disabled={isWeb || clearingHits || hits.total === 0}
              onClick={() => void handleClearHits()}
            >
              {clearingHits ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('settings.privacyMask.hits.clear')}
            </Button>
          </Row>
        </>
      )}
    </Section>
  )
}
