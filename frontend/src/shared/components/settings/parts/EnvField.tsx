// Sprint 18 §PR D — generic .env-backed field renderer.
//
// One <EnvField envKey="NOTION_TOKEN" control="password" label={t(...)}
// helper={t(...)} /> draws a complete Row with the right control type, wires
// blur / Enter → env:set (Esc restores the stored value), optimistically
// updates useEnvStore, and dispatches markRestartRequired on success. Success
// shows inline (SavedIndicator); on failure the typed value stays and a toast
// says why.
//
// SECRETS render as <SecretInput>: write-only (renderer never has the
// plaintext), with an undoable clear. That covers `control="password"` and any
// other key the snapshot reports as secret (REDIS_URL etc.). For the
// secrets that Electron-main itself consumes (LLM_API_KEY,
// MAILAGENT_CLI_API_KEY) use <EnvSecretField> instead — it dual-writes to
// keytar + .env so both Python and the main process see the same key.

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'

import { Input } from '@shared/components/ui/input'
import { Switch } from '@shared/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import { Checkbox } from '@shared/components/ui/checkbox'
import { caps } from '@shared/lib/caps'
import { toastFailure } from '@shared/lib/toastFailure'
import { applyEnvPatch, useEnvStore } from '@shared/state/env'

import { envErrorDetail, settleEnvWrite } from './envWrite'
import { invalidNumberText, validateEnvValue, type EnvFieldFormat } from './envFieldValidation'
import { FieldError } from './FieldError'
import { Row } from './Row'
import { SavedIndicator } from './SavedIndicator'
import { useSaveStatus } from './saveStatus'
import { SecretInput } from './SecretInput'

/** Coerce a ReactNode label into a string for toast titles, which expect a
 *  plain string. Non-string nodes (rare — most labels are i18n strings) fall
 *  back to the envKey so the toast still surfaces something meaningful. */
function labelString(node: React.ReactNode, fallback: string): string {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  return fallback
}

export type EnvFieldControl =
  | 'text'
  | 'number'
  | 'toggle'
  | 'select'
  | 'tag-list'
  | 'multi-check'
  | 'date'
  | 'password'
  | 'readonly'

interface EnvFieldOption {
  value: string
  label: React.ReactNode
}

/** select-only（task 07-12 P3）：分组选项（provider registry on 时功能位选择器按
 *  provider 分组）。与 `options` 可并存——`options` 先渲染为未分组项（如「不设备
 *  模型」空值哨兵），组随后。不传 = 旧扁平渲染，字节级不变。 */
interface EnvFieldOptionGroup {
  label: React.ReactNode
  options: EnvFieldOption[]
}

interface EnvFieldProps {
  envKey: string
  control: EnvFieldControl
  label: React.ReactNode
  helper?: React.ReactNode
  /** 标题旁小图标里的补充说明，见 Row。 */
  tip?: string
  /** 输入框右边的单位（秒、封）。只对 text / number / date 这类单行输入框有效。 */
  unit?: React.ReactNode
  /** Required for control="select" and control="multi-check". */
  options?: EnvFieldOption[]
  /** multi-check-only：键没设置时后台按哪些值生效，没设置时按它们勾选。 */
  defaultValues?: readonly string[]
  /** select-only：分组选项，见 EnvFieldOptionGroup。 */
  optionGroups?: EnvFieldOptionGroup[]
  /** Optional placeholder for text/number/password. */
  placeholder?: string
  /** number-only — whole numbers within these bounds; anything else is refused
   *  before it reaches .env. */
  min?: number
  max?: number
  /** Built-in format check. Clearing a number or formatted field removes the
   *  key, so the backend default applies. */
  format?: EnvFieldFormat
  /** Extra check, run after `format`. Returns the text to show, or null when
   *  the value is fine. */
  validate?: (value: string) => string | null
  /** Disable interaction (e.g. when a parent toggle is off). */
  disabled?: boolean
  /** Hide the field entirely (handy for conditional sub-fields). */
  hidden?: boolean
  /** Skip markRestartRequired on save — for keys the backend hot-reads from
   *  .env (e.g. TAVILY_API_KEY, read live via dotenv_values), so the "需重启"
   *  banner would be misleading. Defaults false (most keys need a restart). */
  hotReload?: boolean
  /** toggle-only — how an UNSET key ('' in the snapshot) renders. Default false
   *  (unset → off), correct for default-false backend flags. Pass true for
   *  default-ON flags (MAILAGENT_MEM0_CAPTURE 等 cutover 后默认开、显式 false 才
   *  回退的键): unset must render as ON or the toggle is lying about the actual
   *  behavior (WebCapabilityRow 先例 — 未设 → 按默认 ON 展示)。Explicit values
   *  ('true'/'false'/garbage) render the same regardless of this prop. */
  defaultOn?: boolean
  /** toggle-only — called instead of saving right away; run `proceed` to save.
   *  For switches that need a confirmation first. */
  onBeforeToggle?: (checked: boolean, proceed: () => void) => void
  /** select-only — render the `placeholder` when the key is UNSET. Radix only
   *  shows a placeholder for value===''|undefined; EnvField maps '' to a
   *  sentinel (needed by callers with a real ''-valued option, e.g. AiTab
   *  LLM_FALLBACK_MODELS), so an unset key otherwise renders a BLANK trigger.
   *  Opt in for enum keys with a backend default (ISLAND_MAIL_NOTIFY_SCOPE 等):
   *  unset → value=undefined → placeholder announces the effective default
   *  (「仅重要（默认）」) instead of blank. Explicit stored values unaffected. */
  placeholderOnEmpty?: boolean
  className?: string
}

function joinTags(value: string): string[] {
  return value
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

export function EnvField({
  envKey,
  control,
  label,
  helper,
  tip,
  unit,
  options,
  optionGroups,
  defaultValues,
  placeholder,
  min,
  max,
  format,
  validate,
  disabled = false,
  hidden = false,
  hotReload = false,
  defaultOn = false,
  onBeforeToggle,
  placeholderOnEmpty = false,
  className
}: EnvFieldProps): React.ReactElement | null {
  const { t } = useTranslation()
  const storeState = useEnvStore((s) => s.state)
  const id = React.useId()
  const [status, setStatus] = useSaveStatus()

  // Remote web (HttpApi) is read-only: env.set is notImplemented, so all write
  // controls render disabled.
  const isWeb = !caps.envWrite

  // store value — for secrets this is '***' (set) or '' (unset); for non-
  // secrets it's the plaintext .env value (managed keys only).
  const storeValue = storeState.status === 'ready' ? (storeState.snapshot.values[envKey] ?? '') : ''
  const isSecret =
    storeState.status === 'ready' ? storeState.snapshot.secretKeys.includes(envKey) : false

  // Local mirror: what the user is currently editing.
  const [local, setLocalValue] = React.useState<string>(storeValue)
  const [invalid, setInvalid] = React.useState<string | null>(null)
  const [submitting, setSubmitting] = React.useState(false)
  // React docs "Storing information from previous renders" pattern: hold the
  // last storeValue we synced from in plain state, then conditionally call
  // setState during render. React bails out when the second setState in the
  // same render matches existing state.
  // https://react.dev/reference/react/useState#storing-information-from-previous-renders
  const [lastSyncedStore, setLastSyncedStore] = React.useState(storeValue)
  if (storeValue !== lastSyncedStore) {
    setLastSyncedStore(storeValue)
    setLocalValue(storeValue)
  }

  if (hidden) return null

  const name = labelString(label, envKey)
  const secret = control === 'password' || isSecret

  async function write(value: string | null): Promise<void> {
    settleEnvWrite(await applyEnvPatch({ [envKey]: value }), { hotReload })
  }

  async function persist(value: string | null): Promise<void> {
    setSubmitting(true)
    setStatus('saving')
    try {
      await write(value)
      setStatus('saved')
    } catch (error) {
      setStatus('failed')
      toastFailure({
        title: t('settings.envField.saveFailed', { label: name }),
        error,
        t,
        detail: envErrorDetail(error, t)
      })
    } finally {
      setSubmitting(false)
    }
  }

  function check(value: string): string | null {
    return validateEnvValue(value, { control, format, min, max }, t) ?? validate?.(value) ?? null
  }

  function commitText(input: HTMLInputElement): void {
    if (submitting) return
    if (input.validity.badInput) {
      setInvalid(
        control === 'date'
          ? t('settings.envField.invalid.date')
          : invalidNumberText({ control, format, min, max }, t)
      )
      return
    }
    if (input.value === storeValue) return
    const value =
      control === 'tag-list'
        ? joinTags(input.value).join(',')
        : format !== undefined
          ? input.value.trim()
          : input.value
    const problem = check(value)
    setInvalid(problem)
    if (problem !== null) return
    if (value === storeValue) {
      setLocalValue(storeValue)
      return
    }
    // 空的数字写进 .env 会让后台服务启动失败，清空就当作「用默认值」。日期照写空值：空的
    // 起始日期表示不按日期过滤。
    const unset = value === '' && (control === 'number' || format !== undefined)
    void persist(unset ? null : value)
  }

  function handleTextKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
    if (e.nativeEvent.isComposing) return
    const input = e.currentTarget
    if (e.key === 'Enter') {
      e.preventDefault()
      commitText(input)
    } else if (
      e.key === 'Escape' &&
      !submitting &&
      (input.value !== storeValue || input.validity.badInput)
    ) {
      e.preventDefault()
      // 填的不是数字时 React 眼里的 value 一直是空串，得直接改输入框才清得掉。
      input.value = storeValue
      setLocalValue(storeValue)
      setInvalid(null)
      setStatus('idle')
    }
  }

  function handleToggle(checked: boolean): void {
    const proceed = (): void => void persist(checked ? 'true' : 'false')
    if (onBeforeToggle) onBeforeToggle(checked, proceed)
    else proceed()
  }

  function handleSelect(value: string): void {
    void persist(value)
  }

  // idle / loading → spinner (first env:get round-trip in flight).
  if (storeState.status === 'idle' || storeState.status === 'loading') {
    return (
      <Row label={label} helper={helper} className={className}>
        <Loader2 className="size-4 animate-spin text-ink-fg-3" aria-label={t('common.loading')} />
      </Row>
    )
  }

  // 读取失败时字段只禁用（不能无限转圈）；原因和「重新加载」由 SettingsShell 在页首统一说明。
  const loadFailed = storeState.status === 'error'

  // Remote web is read-only; a failed load disables writes too.
  // The "remote read-only" notice is surfaced ONCE page-level (SettingsShell
  // banner), not per-field — repeating it on ~72 fields would be noise AND
  // would clobber each field's own helper. Here we only keep the control
  // disabled in web; the helper is preserved verbatim.
  const effectiveDisabled = disabled || isWeb || loadFailed

  const rowProps = {
    label,
    helper,
    tip,
    className,
    status: <SavedIndicator status={status} />
  }

  if (secret) {
    return (
      <Row {...rowProps} htmlFor={id}>
        <SecretInput
          id={id}
          secretKey={envKey}
          name={name}
          hasStored={storeValue.length > 0}
          placeholder={placeholder}
          disabled={effectiveDisabled}
          validate={(value) => check(value.trim())}
          save={(value) => write(format !== undefined ? value.trim() : value)}
          clear={() => write(null)}
          onStatus={setStatus}
        />
      </Row>
    )
  }

  const errorId = `${id}-error`
  const unitId = `${id}-unit`
  // `placeholder` is deliberately NOT included — each case threads its own
  // placeholder so the per-case i18n default (tag-list comma-separated hint etc.)
  // can win over the caller-supplied prop without dropping it on tag-list.
  // readOnly（不是 disabled）：回车保存时焦点要留在输入框里。
  const sharedInputProps = {
    id,
    value: local,
    disabled: effectiveDisabled,
    readOnly: submitting,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      setLocalValue(e.target.value)
      setInvalid(null)
      setStatus('idle')
    },
    onBlur: (e: React.FocusEvent<HTMLInputElement>) => commitText(e.target),
    onKeyDown: handleTextKeyDown,
    'aria-invalid': invalid !== null,
    'aria-describedby':
      [unit !== undefined ? unitId : '', invalid !== null ? errorId : '']
        .filter(Boolean)
        .join(' ') || undefined
  }
  const renderText = (
    type: string,
    width: string,
    extra?: React.InputHTMLAttributes<HTMLInputElement>
  ): React.ReactElement => (
    <Row {...rowProps} htmlFor={id}>
      <div className={width}>
        {unit === undefined ? (
          <Input type={type} placeholder={placeholder} {...sharedInputProps} {...extra} />
        ) : (
          <div className="flex items-center gap-2">
            <Input type={type} placeholder={placeholder} {...sharedInputProps} {...extra} />
            <span id={unitId} className="shrink-0 text-aux text-ink-fg-2">
              {unit}
            </span>
          </div>
        )}
        <FieldError id={errorId} message={invalid} />
      </div>
    </Row>
  )

  switch (control) {
    case 'toggle': {
      // 没读到值时不知道开没开，按 defaultOn 画出来就是在猜。
      if (loadFailed) {
        return (
          <Row {...rowProps}>
            <span
              aria-hidden="true"
              className="block h-[18px] w-[32px] rounded-full border border-dashed border-ink-border bg-ink-3/40"
            />
          </Row>
        )
      }
      // Unset ('') renders the backend default (defaultOn); explicit values are
      // literal. Mirrors WebCapabilityRow's envBool rendering for default-ON keys.
      const isOn = storeValue === '' ? defaultOn : storeValue === 'true' || storeValue === '1'
      return (
        <Row {...rowProps}>
          <Switch
            checked={isOn}
            disabled={effectiveDisabled || submitting}
            onCheckedChange={handleToggle}
            aria-label={name}
          />
        </Row>
      )
    }
    case 'select': {
      // Radix UI SelectItem does not allow an empty string value (it reserves ''
      // for the clear/placeholder semantic and throws at runtime). Options with
      // value='' are mapped to this sentinel for rendering and mapped back on
      // change so callers (e.g. AiTab LLM_FALLBACK_MODELS) need no changes.
      const SELECT_EMPTY_SENTINEL = '__empty__'
      const toDisplay = (v: string): string => (v === '' ? SELECT_EMPTY_SENTINEL : v)
      const fromDisplay = (v: string): string => (v === SELECT_EMPTY_SENTINEL ? '' : v)

      // placeholderOnEmpty：未设键传 undefined 让 Radix 走 placeholder 分支
      // （sentinel 无匹配项时 trigger 是空白，见 prop 注释）。
      const selectValue =
        placeholderOnEmpty && storeValue === ''
          ? undefined
          : storeValue !== undefined
            ? toDisplay(storeValue)
            : undefined
      return (
        <Row {...rowProps}>
          <div className="w-[200px]">
            <Select
              value={selectValue}
              onValueChange={(v) => handleSelect(fromDisplay(v))}
              disabled={effectiveDisabled || submitting}
            >
              <SelectTrigger aria-label={name}>
                <SelectValue
                  placeholder={placeholder ?? t('settings.envField.selectPlaceholder')}
                />
              </SelectTrigger>
              <SelectContent>
                {(options ?? []).map((o) => (
                  <SelectItem key={toDisplay(o.value)} value={toDisplay(o.value)}>
                    {o.label}
                  </SelectItem>
                ))}
                {(optionGroups ?? []).map((g, gi) => (
                  <SelectGroup key={gi}>
                    <SelectLabel>{g.label}</SelectLabel>
                    {g.options.map((o) => (
                      <SelectItem key={toDisplay(o.value)} value={toDisplay(o.value)}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
          </div>
        </Row>
      )
    }
    case 'number':
      return renderText('number', 'w-[140px]', { min, max })
    case 'date':
      return renderText('date', 'w-[180px]')
    case 'multi-check': {
      // 没读到值时不知道勾了哪些，全部不勾、只禁用。
      const checked = loadFailed
        ? []
        : storeValue === ''
          ? (defaultValues ?? [])
          : joinTags(storeValue)
      const toggleOption = (value: string, on: boolean): void => {
        const next = (options ?? [])
          .map((o) => o.value)
          .filter((v) => (v === value ? on : checked.includes(v)))
        void persist(next.join(','))
      }
      return (
        <Row {...rowProps}>
          <div role="group" aria-label={name} className="flex w-[260px] flex-col gap-2">
            {(options ?? []).map((o) => {
              const on = checked.includes(o.value)
              return (
                <label key={o.value} className="flex items-start gap-2 text-aux text-ink-fg">
                  <Checkbox
                    className="mt-0.5"
                    checked={on}
                    // 至少留一项：全不勾写进去的空串和「没设置」分不开。
                    disabled={effectiveDisabled || submitting || (on && checked.length === 1)}
                    onCheckedChange={(next) => toggleOption(o.value, next)}
                  />
                  <span className="min-w-0">{o.label}</span>
                </label>
              )
            })}
          </div>
        </Row>
      )
    }
    case 'tag-list':
      return renderText('text', 'w-[260px]', {
        placeholder: placeholder ?? t('settings.envField.tagListPlaceholder')
      })
    case 'readonly': {
      return (
        <Row {...rowProps}>
          <div className="w-[260px] text-aux text-ink-fg-1 truncate" title={storeValue}>
            {storeValue.length > 0 ? storeValue : <span className="text-ink-fg-3">—</span>}
          </div>
        </Row>
      )
    }
    case 'text':
    default:
      return renderText('text', 'w-[260px]')
  }
}
