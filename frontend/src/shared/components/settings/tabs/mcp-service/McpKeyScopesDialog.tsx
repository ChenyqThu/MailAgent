// Create / edit MCP API key scopes, TTL, and rate-limit dialog.

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import type { McpApiKey, McpKeyBase, McpKeyWithPlaintext } from '@shared/api/types'
import { Loader2 } from '@shared/components/icons'
import { SettingSelect } from '@shared/components/settings/parts/SettingSelect'
import { Button } from '@shared/components/ui/button'
import { Checkbox } from '@shared/components/ui/checkbox'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { Input } from '@shared/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@shared/components/ui/radio-group'
import { Surface } from '@shared/components/ui/Surface'
import { useMailApi } from '@shared/hooks/useMailApi'
import { cn } from '@shared/lib/cn'
import { describeError } from '@shared/lib/describeError'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'

import { formatEpoch, useScopeText, type ScopesDialogTarget } from './mcpServiceUtils'

export function KeyScopesDialog({
  target,
  open,
  onClose,
  onCreated,
  onUpdated
}: {
  target: ScopesDialogTarget
  open: boolean
  onClose: () => void
  onCreated: (r: McpKeyWithPlaintext) => void
  onUpdated: (key: McpApiKey) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const scopeText = useScopeText()
  const editing = target.mode === 'edit' ? target.key : null

  const optionsQuery = useQuery({
    queryKey: qk.mcpService.scopeOptions(),
    queryFn: () => api.mcpService.getScopeOptions()
  })

  const [label, setLabel] = React.useState('')
  const [base, setBase] = React.useState<McpKeyBase>(editing?.base ?? 'readonly')
  const [extra, setExtra] = React.useState<readonly string[]>(editing?.extra ?? [])
  // 自定义组合套不进基础档（如升级后基础档多了新的只读权限），直接进逐项细选，避免保存时丢权限。
  const startGranular = editing?.custom ?? false
  const [advancedOpen, setAdvancedOpen] = React.useState(startGranular)
  const [granularMode, setGranularMode] = React.useState(startGranular)
  const [granularScopes, setGranularScopes] = React.useState<string[]>(
    editing ? [...editing.scopes] : []
  )
  // 已有到期时间的密钥：天数是相对保存时刻算的，反推不出来，默认「保持当前」，不提交有效期。
  const currentExpiry = editing ? formatEpoch(editing.expires_at) : null
  const [ttlChoice, setTtlChoice] = React.useState<string>(currentExpiry ? 'keep' : 'never')
  const ttlDirty = ttlChoice !== (currentExpiry ? 'keep' : 'never')
  const ttlDays = ttlChoice === 'keep' || ttlChoice === 'never' ? null : Number(ttlChoice)
  const [writeRpmText, setWriteRpmText] = React.useState(
    editing?.write_rpm_limit != null ? String(editing.write_rpm_limit) : ''
  )
  const [rpmDirty, setRpmDirty] = React.useState(false)
  const [disabledTools, setDisabledTools] = React.useState<string[]>(
    editing?.disabled_tools ? [...editing.disabled_tools] : []
  )
  const [toolsDirty, setToolsDirty] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)

  const options = optionsQuery.data
  // 按接口给的顺序提交，与勾选先后无关。
  const selectedExtra = options
    ? options.extras.map((e) => e.scope).filter((scope) => extra.includes(scope))
    : []

  function toggleExtra(scope: string, checked: boolean): void {
    setExtra((prev) => (checked ? [...prev, scope] : prev.filter((s) => s !== scope)))
  }

  function enableGranularMode(): void {
    const baseScopes = options?.bases.find((b) => b.id === base)?.scopes ?? []
    setGranularScopes(Array.from(new Set([...baseScopes, ...selectedExtra])))
    setGranularMode(true)
  }

  function toggleGranularScope(scope: string, checked: boolean): void {
    setGranularScopes((prev) =>
      checked ? Array.from(new Set([...prev, scope])) : prev.filter((s) => s !== scope)
    )
  }

  function toggleDisabledTool(toolName: string, disabled: boolean): void {
    setToolsDirty(true)
    setDisabledTools((prev) =>
      disabled ? Array.from(new Set([...prev, toolName])) : prev.filter((n) => n !== toolName)
    )
  }

  async function handleSubmit(): Promise<void> {
    setSubmitting(true)
    const rpmTrim = writeRpmText.trim()
    const parsedRpm = rpmTrim === '' ? null : Math.max(1, Math.trunc(Number(rpmTrim)))
    const usePolicy = granularMode || ttlDirty || rpmDirty || toolsDirty
    try {
      if (editing) {
        if (usePolicy && api.mcpService.updateKeyPolicy) {
          const updated = await api.mcpService.updateKeyPolicy(editing.id, {
            ...(granularMode ? { scopes: granularScopes } : { base, extra: [...selectedExtra] }),
            ...(ttlDirty
              ? { ttl_days: ttlDays, ...(ttlDays === null ? { expires_at: null } : {}) }
              : {}),
            ...(rpmDirty ? { write_rpm_limit: Number.isFinite(parsedRpm) ? parsedRpm : null } : {}),
            ...(toolsDirty ? { disabled_tools: disabledTools } : {})
          })
          onUpdated(updated)
        } else {
          onUpdated(await api.mcpService.updateKeyScopes(editing.id, base, selectedExtra))
        }
      } else if (usePolicy && api.mcpService.createKeyWithPolicy) {
        const created = await api.mcpService.createKeyWithPolicy({
          label: label.trim(),
          ...(granularMode ? { scopes: granularScopes } : { base, extra: [...selectedExtra] }),
          ...(ttlDirty && ttlDays != null ? { ttl_days: ttlDays } : {}),
          ...(disabledTools.length > 0 ? { disabled_tools: disabledTools } : {}),
          ...(parsedRpm != null && Number.isFinite(parsedRpm) ? { write_rpm_limit: parsedRpm } : {})
        })
        onCreated(created)
      } else {
        onCreated(await api.mcpService.createKey(label.trim(), base, selectedExtra))
      }
    } catch (err) {
      toastFailure({
        title: t(
          editing ? 'settings.mcp.keys.updateScopesFailed' : 'settings.mcp.keys.createFailed'
        ),
        error: err,
        t
      })
    } finally {
      setSubmitting(false)
    }
  }

  const hasGranularCapabilities =
    options != null &&
    ((options.read_scopes?.length ?? 0) > 0 ||
      (options.available_tools?.length ?? 0) > 0 ||
      (options.ttl_presets_days?.length ?? 0) > 0)

  const canSubmit =
    options != null &&
    (editing != null || label.trim() !== '') &&
    (!granularMode || granularScopes.length > 0)

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        dismiss={{
          dirty:
            submitting ||
            label.trim() !== '' ||
            base !== (editing?.base ?? 'readonly') ||
            extra.join() !== (editing?.extra ?? []).join() ||
            granularMode !== startGranular ||
            (granularMode &&
              [...granularScopes].sort().join() !== [...(editing?.scopes ?? [])].sort().join()) ||
            ttlDirty ||
            rpmDirty ||
            toolsDirty
        }}
        className="max-w-md max-h-[90vh] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle>
            {editing
              ? t('settings.mcp.editScopes.title', { label: editing.label })
              : t('settings.mcp.create.title')}
          </DialogTitle>
          <DialogDescription>
            {editing ? t('settings.mcp.editScopes.desc') : t('settings.mcp.create.desc')}
          </DialogDescription>
        </DialogHeader>

        {editing ? null : (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="mcp-key-label" className="text-body font-semibold text-ink-fg">
              {t('settings.mcp.create.nameLabel')}
            </label>
            <Input
              id="mcp-key-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t('settings.mcp.create.namePlaceholder')}
            />
          </div>
        )}

        {optionsQuery.isError ? (
          <div className="flex items-center justify-between gap-2 text-aux">
            <span className="text-fail">{describeError(optionsQuery.error, t).message}</span>
            <Button size="sm" variant="secondary" onClick={() => void optionsQuery.refetch()}>
              {t('common.reload')}
            </Button>
          </div>
        ) : !options ? (
          <div className="flex justify-center py-4">
            <Loader2
              className="size-4 animate-spin text-ink-fg-2"
              aria-label={t('common.loading')}
            />
          </div>
        ) : (
          <>
            {!granularMode ? (
              <>
                <div className="flex flex-col gap-1.5">
                  <div className="text-body font-semibold text-ink-fg">
                    {t('settings.mcp.create.baseLabel')}
                  </div>
                  <RadioGroup
                    value={base}
                    onValueChange={(v) => setBase(v as McpKeyBase)}
                    aria-label={t('settings.mcp.create.baseLabel')}
                    className="gap-0 divide-y divide-[var(--hairline)]"
                  >
                    {options.bases.map(({ id: b }) => {
                      const id = `mcp-base-${b}`
                      return (
                        <label key={b} className="flex cursor-pointer items-start gap-2.5 py-2">
                          <RadioGroupItem
                            value={b}
                            id={id}
                            aria-labelledby={`${id}-label`}
                            aria-describedby={`${id}-desc`}
                            className="mt-[3px] shrink-0"
                          />
                          <span className="min-w-0 flex-1">
                            <span id={`${id}-label`} className="block text-body text-ink-fg">
                              {t(`settings.mcp.presets.${b}.label`)}
                            </span>
                            <span id={`${id}-desc`} className="block text-aux text-ink-fg-2">
                              {t(`settings.mcp.presets.${b}.desc`)}
                            </span>
                          </span>
                        </label>
                      )
                    })}
                  </RadioGroup>
                </div>

                <div className="flex flex-col gap-1.5">
                  <div className="text-body font-semibold text-ink-fg">
                    {t('settings.mcp.create.extraLabel')}
                  </div>
                  <div className="divide-y divide-[var(--hairline)]">
                    {options.extras.map(({ scope, risk }) => {
                      const high = risk === 'high'
                      const checked = extra.includes(scope)
                      const descId = `mcp-extra-${scope.replace(/[^a-zA-Z0-9]/g, '-')}-desc`
                      const desc = scopeText.desc(scope)
                      return (
                        <label
                          key={scope}
                          data-risk={risk}
                          className="flex cursor-pointer items-start gap-2.5 py-2"
                        >
                          <Checkbox
                            className="mt-0.5"
                            checked={checked}
                            onCheckedChange={(next) => toggleExtra(scope, next)}
                            aria-label={scopeText.label(scope)}
                            aria-describedby={desc ? descId : undefined}
                          />
                          <div className="min-w-0 flex-1">
                            {/* 没有说明可上色时，风险落在名称上。 */}
                            <div
                              className={cn(
                                'text-body',
                                high && !desc ? 'text-warn' : 'text-ink-fg'
                              )}
                            >
                              {scopeText.label(scope)}
                            </div>
                            {desc ? (
                              <div
                                id={descId}
                                className={cn('text-aux', high ? 'text-warn' : 'text-ink-fg-2')}
                              >
                                {desc}
                              </div>
                            ) : null}
                          </div>
                        </label>
                      )
                    })}
                  </div>
                </div>
              </>
            ) : null}

            {hasGranularCapabilities ? (
              <div className="border-t border-[var(--hairline)] pt-2.5">
                <button
                  type="button"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen((prev) => !prev)}
                  className="flex min-h-6 items-center gap-1.5 rounded-[var(--r-small)] text-aux text-ink-fg-1 transition-colors duration-fast hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
                >
                  <CollapseChevron expanded={advancedOpen} />
                  <span>{t('settings.mcp.policy.advancedToggle')}</span>
                </button>
                {advancedOpen ? (
                  <Surface className="mt-2 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-aux font-semibold text-ink-fg">
                        {t('settings.mcp.policy.scopeModeLabel')}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          if (granularMode) setGranularMode(false)
                          else enableGranularMode()
                        }}
                      >
                        {granularMode
                          ? t('settings.mcp.policy.usePresetMode')
                          : t('settings.mcp.policy.useGranularMode')}
                      </Button>
                    </div>

                    {granularMode ? (
                      <div className="space-y-2">
                        {(options.read_scopes?.length ?? 0) > 0 && (
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-aux text-ink-fg-2">
                                {t('settings.mcp.policy.readScopesLabel')}
                              </span>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  setGranularScopes((cur) =>
                                    Array.from(new Set([...cur, ...(options.read_scopes ?? [])]))
                                  )
                                }
                                className="h-6 px-1.5 font-normal text-ink-fg-2"
                              >
                                {t('settings.mcp.policy.selectAllRead')}
                              </Button>
                            </div>
                            <div className="grid grid-cols-2 gap-x-3">
                              {(options.read_scopes ?? []).map((scope) => (
                                <label
                                  key={scope}
                                  className="flex cursor-pointer items-center gap-2 py-1 text-aux text-ink-fg"
                                >
                                  <Checkbox
                                    checked={granularScopes.includes(scope)}
                                    onCheckedChange={(checked) =>
                                      toggleGranularScope(scope, checked)
                                    }
                                    aria-label={scopeText.label(scope)}
                                  />
                                  <span className="truncate">{scopeText.label(scope)}</span>
                                </label>
                              ))}
                            </div>
                          </div>
                        )}
                        {(options.write_scopes?.length ?? 0) > 0 && (
                          <div className="space-y-1">
                            <div className="text-aux text-ink-fg-2">
                              {t('settings.mcp.policy.writeScopesLabel')}
                            </div>
                            <div className="grid grid-cols-2 gap-x-3">
                              {(options.write_scopes ?? []).map(({ scope, risk }) => (
                                <label
                                  key={scope}
                                  className="flex cursor-pointer items-center gap-2 py-1 text-aux"
                                >
                                  <Checkbox
                                    checked={granularScopes.includes(scope)}
                                    onCheckedChange={(checked) =>
                                      toggleGranularScope(scope, checked)
                                    }
                                    aria-label={scopeText.label(scope)}
                                  />
                                  <span
                                    className={cn(
                                      'truncate',
                                      risk === 'high' ? 'text-warn' : 'text-ink-fg'
                                    )}
                                  >
                                    {scopeText.label(scope)}
                                  </span>
                                </label>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : null}

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label htmlFor="mcp-key-ttl" className="mb-1 block text-aux text-ink-fg-2">
                          {t('settings.mcp.policy.ttlLabel')}
                        </label>
                        <SettingSelect
                          id="mcp-key-ttl"
                          ariaLabel={t('settings.mcp.policy.ttlLabel')}
                          value={ttlChoice}
                          onChange={setTtlChoice}
                          className="w-full max-w-none"
                          options={[
                            ...(currentExpiry
                              ? [
                                  {
                                    value: 'keep',
                                    label: t('settings.mcp.policy.ttlKeep', { time: currentExpiry })
                                  }
                                ]
                              : []),
                            { value: 'never', label: t('settings.mcp.policy.ttlNever') },
                            ...[7, 30, 90].map((days) => ({
                              value: String(days),
                              label: t('settings.mcp.policy.ttlDays', { days })
                            }))
                          ]}
                        />
                      </div>
                      <div>
                        <label htmlFor="mcp-key-rpm" className="mb-1 block text-aux text-ink-fg-2">
                          {t('settings.mcp.policy.writeRpmLabel')}
                        </label>
                        <Input
                          id="mcp-key-rpm"
                          type="number"
                          min={1}
                          max={10000}
                          value={writeRpmText}
                          onChange={(e) => {
                            setRpmDirty(true)
                            setWriteRpmText(e.target.value)
                          }}
                          placeholder={t('settings.mcp.policy.writeRpmUnlimited')}
                        />
                      </div>
                    </div>

                    {(options.available_tools?.length ?? 0) > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-aux text-ink-fg-2">
                          {t('settings.mcp.policy.disabledToolsLabel')}
                        </div>
                        <div className="max-h-36 overflow-y-auto border-y border-[var(--hairline)] py-1 scrollbar-thin">
                          {(options.available_tools ?? []).map((tool) => {
                            const rawToolName = tool.tool || tool.name.replace(/^mailagent_/, '')
                            const isOff = disabledTools.includes(rawToolName)
                            return (
                              <label
                                key={tool.name}
                                className="flex min-h-6 cursor-pointer items-center justify-between gap-2 text-aux"
                              >
                                <HoverTip text={tool.name}>
                                  <span className="truncate text-aux text-ink-fg">
                                    {tool.title || tool.name}
                                  </span>
                                </HoverTip>
                                <span className="inline-flex shrink-0 items-center gap-1.5 text-aux text-ink-fg-2">
                                  <Checkbox
                                    checked={!isOff}
                                    onCheckedChange={(enabled) =>
                                      toggleDisabledTool(rawToolName, !enabled)
                                    }
                                    aria-label={tool.title || tool.name}
                                  />
                                  <span>
                                    {isOff
                                      ? t('settings.mcp.policy.toolDisabled')
                                      : t('settings.mcp.policy.toolEnabled')}
                                  </span>
                                </span>
                              </label>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  </Surface>
                ) : null}
              </div>
            ) : null}
          </>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('settings.mcp.cancel')}
          </Button>
          <Button pending={submitting} onClick={() => void handleSubmit()} disabled={!canSubmit}>
            {editing ? t('settings.mcp.editScopes.submit') : t('settings.mcp.create.submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
