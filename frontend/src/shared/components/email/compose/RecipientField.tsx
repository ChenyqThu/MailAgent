// Compose recipient chip field (To / Cc / Bcc).
//
// The field itself is the input surface: chips + an inline text input flow in one
// wrap, and clicking the blank area focuses the input (design/compose §2.1).
// `values` stays a plain string[] so ComposePanel keeps its existing wiring;
// display names / internal-external status are derived per-render (name from an
// autocomplete cache, internal from the domain list), never stored in `values`.
//
// Capabilities (design/compose-handoff §2):
//  1. inline editing            — field is the input; blank click focuses it.
//  2. avatar autocomplete       — email:contactSuggest (debounced), avatar + name
//                                 + org + email rows (行形态对齐通讯录既有的
//                                 PersonPicker: 姓名 / 组织 / 主邮箱三段); a valid
//                                 unmatched email gets an "添加 xxx" row.
//                                 补全按**姓名或邮箱**命中 —— 服务端两条 lane
//                                 (邮件头聚合 + 通讯录 display_name/formal_name/
//                                 organization/name_variants) 合流后做子串匹配,
//                                 中文名同样命中。
//  3. full keyboard             — empty-input ←/Backspace enters chip-select;
//                                 ←/→ move; Backspace/Delete remove; Enter opens
//                                 detail; Esc exits; dropdown ↑/↓/Enter/Tab;
//                                 Enter / , / ; (or space when the token has @)
//                                 commits a chip.
//  4. paste-split               — pasting text with multiple addresses splits
//                                 into one chip each.
//  5. internal / external       — external chips carry a yellow globe icon;
//                                 internal domains come from the
//                                 `internalDomains` prop, else the fixed org
//                                 whitelist (DEFAULT_INTERNAL_DOMAINS).
//  6. chip detail popover       — avatar / name / email / badge + edit·copy·remove
//                                 (RecipientDetailPopover, .glass-pop material).
//  7. cross-field dedup         — `excludeEmails` is filtered from suggestions and
//                                 blocked from being added (mirrors self-filter).
//  8. directory names on chips  — 预填 (reply/forward/草稿续编) 的收件人用户一个字
//                                 没打, 补全查询不会发 ⇒ 只靠补全学名字的话那些
//                                 chip 恒是裸邮箱。故 chip 名字有两个来源:
//                                 通讯录批量解析 (useRecipientDirectoryNames, 权威)
//                                 > 补全学到的邮件头名字; 都没有才回落邮箱。
//                                 title 恒带完整地址 (显示名字时也看得到原地址)。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CircleAlert, Globe, PlusIcon, TriangleAlert } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Chip } from '@shared/components/ui/Chip'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import type { ContactSuggestion } from '@shared/api/types'
import { ContactSuggestAddRow, ContactSuggestRow } from './ContactSuggestRow'
import { useContactSuggest } from './contact-suggest'
import { DEFAULT_INTERNAL_DOMAINS, isExternalAddress } from './externalAddress'
import { RecipientAvatar } from './recipient-avatar'
import { RecipientDetailPopover } from './recipient-detail'
import { useRecipientDirectoryNames } from './useRecipientDirectory'

interface Props {
  label: string
  values: string[]
  placeholder: string
  onChange: (next: string[]) => void
  /** Owner email — filtered out of additions + suggestions (case-insensitive). */
  selfEmail?: string | null
  /** Cross-field dedup: excluded from suggestions AND blocked from being added. */
  excludeEmails?: string[]
  /** Domains treated as internal; default = DEFAULT_INTERNAL_DOMAINS. */
  internalDomains?: string[]
  /** Focus the input on mount (new-compose To field). */
  autoFocus?: boolean
  /** 输入框里还没变成收件人的文字。发送前要看有没有没写完的。 */
  onInputChange?: (text: string) => void
  /** 字段下方的提示：漏填，或有一段不是完整地址。 */
  error?: string
  /** 刚被自动加进来的地址，高亮一下。 */
  justAdded?: string | null
  /** excludeEmails 里的地址在哪一栏（栏名）。加不进来时要说清楚它在哪。 */
  locate?: (email: string) => string | null
  /** 把另一栏里的这个人挪到这一栏。 */
  onMoveHere?: (email: string) => void
  /** 这一行右端的按钮（显示抄送、收起）。 */
  trailing?: React.ReactNode
}

/** 加不进来的地址：本人，或已经在另一栏（field = 那一栏的名字）。 */
interface Rejection {
  email: string
  self: boolean
  field: string | null
}

// Address-looking token finder (paste / comma-typed multi). Parens / quotes /
// square brackets are excluded from tokens so "Alice (alice@example.com)"
// yields the bare address; apostrophes stay in (o'brien@x.com is legal) and
// get edge-trimmed by canonicalizeEmail.
const EMAIL_RE = /[^\s,;<>()"[\]]+@[^\s,;<>()"[\]]+\.[^\s,;<>()"[\]]+/g
// A cleaned token that looks like a complete address.
const SINGLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
// Stray wrapping punctuation around a pasted/typed token (quotes, brackets,
// trailing prose dots/commas).
const EDGE_TRIM_RE = /^[\s"'<>()[\]{},;:.]+|[\s"'<>()[\]{},;:.]+$/g
// Junk that must not survive inside an address (RFC quoted-local exotica is
// out of scope for a compose chip field).
const INNER_JUNK_RE = /["<>()[\]{}]/

/**
 * 单一 canonical 入口（codex review Finding 6）：规整前后引号/括号/尖括号/标点
 * → 形状校验；返回 null = 拒收。粘贴 / 输入提交 / blur 提交 / chip 编辑四条
 * 提交路全走它（去重统一在 addTokens / commitChipEdit 按 lower-case 比对）。
 */
function canonicalizeEmail(raw: string): string | null {
  const stripped = raw.replace(EDGE_TRIM_RE, '')
  if (!stripped || INNER_JUNK_RE.test(stripped)) return null
  return SINGLE_EMAIL_RE.test(stripped) ? stripped : null
}

function extractEmails(raw: string): string[] {
  const out: string[] = []
  for (const token of raw.match(EMAIL_RE) ?? []) {
    const email = canonicalizeEmail(token)
    if (email) out.push(email)
  }
  return out
}

/** 逗号、分号隔开的几段里没有地址的那几段。收走地址时留在输入框里，不能悄悄丢掉。
 *  「Li, Bob <bob@x.com>」里尖括号前面的是姓名，逗号不算分隔。 */
function withoutEmails(raw: string): string {
  return raw
    .replace(/[^;<>]*<[^<>]*>/g, ';')
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter((part) => part !== '' && extractEmails(part).length === 0)
    .join(', ')
}

/** 地址收成 chip 之后输入框里留下的：不是地址的文字，加上没加进来的地址。 */
function keepRest(raw: string, rejected: readonly Rejection[]): string {
  return [withoutEmails(raw), ...rejected.map((r) => r.email)].filter(Boolean).join(', ')
}

interface ChipContact {
  email: string
  name: string
  external: boolean
  /** false when no internal-domain list is known. */
  determinable: boolean
}

export function RecipientField({
  label,
  values,
  placeholder,
  onChange,
  selfEmail,
  excludeEmails,
  internalDomains,
  autoFocus,
  onInputChange,
  error,
  justAdded,
  locate,
  onMoveHere,
  trailing
}: Props): React.ReactElement {
  const { t } = useTranslation()
  const [input, setInput] = useState('')
  const [focused, setFocused] = useState(false)
  // Esc dismisses the dropdown without clearing the input; reset on next edit.
  const [dismissed, setDismissed] = useState(false)
  const [cursorIndex, setCursorIndex] = useState(0)
  // 用户用 ↑↓ 或鼠标挪过高亮时记下当时的输入；输入一变就失效。
  const [movedFor, setMovedFor] = useState<string | null>(null)
  // Keyboard chip-selection mode (index into `values`, or null when typing).
  const [chipSel, setChipSel] = useState<number | null>(null)
  const [editingIdx, setEditingIdx] = useState<number | null>(null)
  const [detail, setDetail] = useState<{ index: number; rect: DOMRect } | null>(null)
  // email(lower) → display name, accumulated from picks + loaded suggestions.
  const [learnedNames, setLearnedNames] = useState<Readonly<Record<string, string>>>({})
  // 没加进来的地址留在输入框里，这里说明原因；改了输入就收掉。
  const [rejection, setRejection] = useState<Rejection | null>(null)
  // 正在编辑的 chip 改成了加不进来的样子：留在编辑态并说明。改到一半的文字也算这一栏没写完
  // 的，发送时要拦下，不能按原来的地址发出去。
  const [chipEditError, setChipEditError] = useState<{ text: string; message: string } | null>(null)
  // 回车或离开输入框时，框里还不是地址的那段文字。查完确实没有这个联系人才说它不完整。
  const [submitted, setSubmitted] = useState<string | null>(null)

  const inputRef = useRef<HTMLInputElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)

  const unfinished = chipEditError?.text ?? input
  useEffect(() => {
    onInputChange?.(unfinished)
    return () => onInputChange?.('')
  }, [unfinished, onInputChange])

  // 高亮只播一次：前面的人被移除时这个 chip 会重建。
  const [highlighted, setHighlighted] = useState<string | null>(null)

  const normalizedSelf = (selfEmail ?? '').trim().toLowerCase()

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus()
  }, [autoFocus])

  const valuesLower = useMemo(() => values.map((v) => v.toLowerCase()), [values])
  const valuesLowerSet = useMemo(() => new Set(valuesLower), [valuesLower])

  // Self + already-picked + cross-field addresses: never re-suggested, never added.
  const blockedSet = useMemo(
    () =>
      new Set(
        [normalizedSelf, ...(excludeEmails ?? []).map((e) => e.trim().toLowerCase())].filter(
          Boolean
        )
      ),
    [normalizedSelf, excludeEmails]
  )
  const exclude = useMemo(() => [...blockedSet, ...valuesLower], [blockedSet, valuesLower])

  // Internal domains: explicit prop wins; otherwise the fixed org whitelist.
  const internalDomainSet = useMemo(() => {
    const list =
      internalDomains && internalDomains.length > 0 ? internalDomains : DEFAULT_INTERNAL_DOMAINS
    return new Set(list.map((d) => d.trim().toLowerCase()).filter(Boolean))
  }, [internalDomains])

  const isExternal = useCallback(
    (email: string): boolean => isExternalAddress(email, internalDomainSet),
    [internalDomainSet]
  )

  // 通讯录批量解析（预填 chip 的名字来源；补全查询不会为它们发起）。
  const directoryNames = useRecipientDirectoryNames(values)

  const buildChip = useCallback(
    (addr: string): ChipContact => {
      const key = addr.toLowerCase()
      return {
        email: addr,
        // 通讯录 display_name 权威 > 邮件头/补全学到的名字 > 裸邮箱（调用方回落）。
        name: directoryNames.get(key) ?? learnedNames[key] ?? '',
        external: isExternal(addr),
        determinable: internalDomainSet.size > 0
      }
    },
    [directoryNames, isExternal, internalDomainSet, learnedNames]
  )

  const trimmed = input.trim()
  // debounce + 查询键 + 条数上限归 ./contact-suggest（日历与会者字段同源）；
  // gated on focus so the dropdown only queries while the user is in the field.
  // 离开输入框时还没查完的那一次要查完，才知道有没有这个联系人。
  const {
    debounced,
    suggestions,
    isError: suggestFailed,
    isFetching: suggesting
  } = useContactSuggest({
    query: input,
    enabled: focused || (submitted !== null && submitted === trimmed),
    exclude
  })

  // Learn names as suggestions stream in; upgrade any matching chip's label.
  const [prevSuggestions, setPrevSuggestions] = useState(suggestions)
  if (prevSuggestions !== suggestions) {
    setPrevSuggestions(suggestions)
    let updates: Record<string, string> | null = null
    for (const s of suggestions) {
      if (!s.name) continue
      const key = s.email.toLowerCase()
      if ((updates?.[key] ?? learnedNames[key]) !== s.name) {
        updates ??= { ...learnedNames }
        updates[key] = s.name
      }
    }
    if (updates) setLearnedNames(updates)
  }

  // The raw-add row ("添加 xxx") shows when the canonicalized input is a complete
  // address not already suggested or picked or blocked.
  const canonicalInput = canonicalizeEmail(trimmed)
  const rawAddVisible =
    canonicalInput !== null &&
    !suggestions.some((c) => c.email.toLowerCase() === canonicalInput.toLowerCase()) &&
    !valuesLowerSet.has(canonicalInput.toLowerCase()) &&
    !blockedSet.has(canonicalInput.toLowerCase())

  const optionCount = suggestions.length + (rawAddVisible ? 1 : 0)
  const dropdownOpen = focused && !dismissed && optionCount > 0

  // Clamp highlight when the option list shrinks under us (render-time setState,
  // react.dev "adjust state on prop change").
  const maxIndex = Math.max(0, optionCount - 1)
  if (cursorIndex > maxIndex) {
    setCursorIndex(maxIndex)
  }

  // 打的已是完整地址：默认高亮与它完全相同的那一行，没有就高亮「添加」行；两者都没有
  // （人已在这一栏）就不高亮，回车按打的字提交。否则往来更多、只是包含这串字的人排在
  // 第一位，回车会把信发给别人。用户挪过高亮才按挪到的那行选。
  const exactIndex =
    canonicalInput === null
      ? -1
      : suggestions.findIndex((c) => c.email.toLowerCase() === canonicalInput.toLowerCase())
  const highlightedIndex =
    canonicalInput === null || movedFor === input
      ? cursorIndex
      : exactIndex >= 0
        ? exactIndex
        : rawAddVisible
          ? suggestions.length
          : -1
  const moveHighlight = useCallback(
    (index: number): void => {
      setCursorIndex(index)
      setMovedFor(input)
    },
    [input]
  )

  const rejectionOf = useCallback(
    (email: string): Rejection | null => {
      const lower = email.toLowerCase()
      if (!blockedSet.has(lower)) return null
      if (lower === normalizedSelf) return { email, self: true, field: null }
      return { email, self: false, field: locate?.(email) ?? null }
    },
    [blockedSet, normalizedSelf, locate]
  )

  /** 返回加不进来的那些。已经在这一栏里的不算：人就在眼前。 */
  const addTokens = useCallback(
    (tokens: string[]): Rejection[] => {
      const seen = new Set(valuesLower)
      const next = [...values]
      const rejected: Rejection[] = []
      for (const tok of tokens) {
        const lower = tok.toLowerCase()
        if (seen.has(lower)) continue
        const why = rejectionOf(tok)
        if (why !== null) {
          rejected.push(why)
          continue
        }
        seen.add(lower)
        next.push(tok)
      }
      if (next.length !== values.length) onChange(next)
      setRejection(rejected[0] ?? null)
      return rejected
    },
    [values, valuesLower, onChange, rejectionOf]
  )

  const commitInput = useCallback((): boolean => {
    const emails = extractEmails(input)
    if (emails.length === 0) return false
    setInput(keepRest(input, addTokens(emails)))
    setDismissed(false)
    return true
  }, [input, addTokens])

  /** 回车和离开输入框：收走地址，剩下的文字记下来等着说明。 */
  const submitInput = useCallback((): boolean => {
    const committed = commitInput()
    setSubmitted(committed ? withoutEmails(input) : trimmed)
    return committed
  }, [commitInput, input, trimmed])

  const selectSuggestion = useCallback(
    (c: ContactSuggestion) => {
      const name = c.name
      if (name) {
        const key = c.email.toLowerCase()
        setLearnedNames((prev) => (prev[key] === name ? prev : { ...prev, [key]: name }))
      }
      addTokens([c.email])
      setInput('')
      setCursorIndex(0)
      inputRef.current?.focus()
    },
    [addTokens]
  )

  const pickRawAdd = useCallback(() => {
    if (!canonicalInput) return
    addTokens([canonicalInput])
    setInput('')
    setCursorIndex(0)
    inputRef.current?.focus()
  }, [canonicalInput, addTokens])

  const removeAt = useCallback(
    (idx: number) => onChange(values.filter((_, i) => i !== idx)),
    [values, onChange]
  )

  // 行内 chip 编辑提交（blur / Enter）：与其余三条提交路同走 canonicalizeEmail。
  // 改成不完整的地址、本人或另一栏里的人：留在编辑态说明原因，返回 false；
  // 改成这一栏里已有的人 → 合并去重（移除本 chip）。
  const commitChipEdit = useCallback(
    (idx: number, raw: string): boolean => {
      const v = raw.trim()
      const canonical = v === '' ? null : canonicalizeEmail(v)
      const why = canonical === null ? null : rejectionOf(canonical)
      if (v !== '' && (canonical === null || why !== null)) {
        setChipEditError({
          text: v,
          message:
            why === null
              ? t('compose.recipient.invalid', { text: v })
              : why.self
                ? t('compose.recipient.self')
                : why.field !== null
                  ? t('compose.recipient.inOther', { field: why.field })
                  : t('compose.recipient.invalid', { text: v })
        })
        return false
      }
      setEditingIdx(null)
      setChipEditError(null)
      if (canonical === null) {
        onChange(values.filter((_, j) => j !== idx))
        return true
      }
      const lower = canonical.toLowerCase()
      if (values.some((x, j) => j !== idx && x.toLowerCase() === lower)) {
        onChange(values.filter((_, j) => j !== idx))
        return true
      }
      if (values[idx] === canonical) return true
      const next = [...values]
      next[idx] = canonical
      onChange(next)
      return true
    },
    [values, onChange, rejectionOf, t]
  )

  const openDetailAt = useCallback((idx: number) => {
    const el = wrapRef.current?.querySelectorAll('[data-recipient-chip]')[idx]
    const rect = el?.getBoundingClientRect()
    if (rect) setDetail({ index: idx, rect })
  }, [])

  const handleKey = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      // 1. Keyboard chip-selection mode (input is empty; input keeps focus).
      if (chipSel !== null) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault()
          setChipSel(Math.max(0, chipSel - 1))
          return
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault()
          if (chipSel >= values.length - 1) {
            setChipSel(null)
            inputRef.current?.focus()
          } else {
            setChipSel(chipSel + 1)
          }
          return
        }
        if (e.key === 'Backspace' || e.key === 'Delete') {
          e.preventDefault()
          removeAt(chipSel)
          if (values.length <= 1) {
            setChipSel(null)
            inputRef.current?.focus()
          } else {
            setChipSel(chipSel > 0 ? chipSel - 1 : 0)
          }
          return
        }
        // ⌘↩ 是发送，交给撰写面板。
        if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
          e.preventDefault()
          openDetailAt(chipSel)
          return
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          e.nativeEvent.stopImmediatePropagation()
          setChipSel(null)
          inputRef.current?.focus()
          return
        }
        // Any printable key → leave selection mode and let it type into the input.
        if (e.key.length === 1) setChipSel(null)
      }

      // 2. Dropdown navigation.
      if (dropdownOpen) {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          moveHighlight((highlightedIndex + 1) % optionCount)
          return
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          moveHighlight(
            highlightedIndex < 0
              ? optionCount - 1
              : (highlightedIndex - 1 + optionCount) % optionCount
          )
          return
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault()
          // 打的是一个加不进来的完整地址：说明原因，不要换成下拉里别的人。
          if (e.key === 'Enter' && canonicalInput !== null && rejectionOf(canonicalInput)) {
            commitInput()
            return
          }
          if (highlightedIndex < 0) {
            commitInput()
          } else if (highlightedIndex < suggestions.length) {
            const c = suggestions[highlightedIndex]
            if (c) selectSuggestion(c)
            // 高亮的联系人不是用户打的字：这次 ⌘↩ 只确认联系人，看过再按一次才发送。
            if (
              e.key === 'Enter' &&
              (e.metaKey || e.ctrlKey) &&
              c?.email.toLowerCase() !== canonicalInput?.toLowerCase()
            ) {
              e.nativeEvent.stopImmediatePropagation()
            }
          } else if (rawAddVisible) {
            pickRawAdd()
          }
          return
        }
        if (e.key === 'Escape') {
          // Swallow so ComposePanel's Escape shortcut doesn't close compose.
          e.preventDefault()
          e.nativeEvent.stopImmediatePropagation()
          setDismissed(true)
          return
        }
      }

      // 3. Commit the typed token as a chip.
      if (
        (e.key === 'Enter' ||
          e.key === ',' ||
          e.key === ';' ||
          (e.key === ' ' && input.includes('@'))) &&
        trimmed
      ) {
        // ⌘↩ 是发送，没写完的由撰写面板说明。
        const submit = e.key === 'Enter' && !e.metaKey && !e.ctrlKey
        if (submit ? submitInput() : commitInput()) e.preventDefault()
        return
      }

      // 4. Enter chip-selection from the empty input (Backspace or ←-at-start).
      if (e.key === 'Backspace' && input === '' && values.length > 0) {
        e.preventDefault()
        setChipSel(values.length - 1)
        return
      }
      if (
        e.key === 'ArrowLeft' &&
        input === '' &&
        values.length > 0 &&
        e.currentTarget.selectionStart === 0
      ) {
        e.preventDefault()
        setChipSel(values.length - 1)
      }
    },
    [
      chipSel,
      values,
      removeAt,
      openDetailAt,
      dropdownOpen,
      optionCount,
      highlightedIndex,
      moveHighlight,
      suggestions,
      rawAddVisible,
      selectSuggestion,
      pickRawAdd,
      canonicalInput,
      rejectionOf,
      input,
      trimmed,
      commitInput,
      submitInput
    ]
  )

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLInputElement>) => {
      const text = e.clipboardData.getData('text')
      const emails = extractEmails(text)
      // Only intercept when the paste actually carries addresses; otherwise let
      // it drop into the input normally (e.g. pasting a half-typed local part).
      if (emails.length >= 1 && (emails.length > 1 || /[\s,;<>]/.test(text.trim()))) {
        e.preventDefault()
        // 框里已经打的字留着，选中的那段照常被替换。
        const { value, selectionStart, selectionEnd } = e.currentTarget
        const typed = value.slice(0, selectionStart ?? 0) + value.slice(selectionEnd ?? 0)
        const all = `${typed}, ${text}`
        setInput(keepRest(all, addTokens(extractEmails(all))))
        setDismissed(false)
      }
    },
    [addTokens]
  )

  const commitOnBlur = useCallback(() => {
    setFocused(false)
    submitInput()
  }, [submitInput])

  const listboxId = `recipient-suggest-${label}`
  const errorId = `${listboxId}-error`
  const rejectionText =
    rejection === null
      ? null
      : rejection.self
        ? t('compose.recipient.self')
        : rejection.field !== null
          ? t('compose.recipient.inOther', { field: rejection.field })
          : null
  const incompleteText =
    trimmed !== '' &&
    submitted === trimmed &&
    debounced === trimmed &&
    !suggesting &&
    suggestions.length === 0
      ? t('compose.recipient.incomplete', { text: trimmed })
      : null
  // 自己这一栏的说明优先于撰写面板传进来的（漏填、没写完）。
  const fieldError = chipEditError?.message ?? rejectionText ?? incompleteText ?? error ?? null
  // 地址重复或是本人只是没加进来，换个写法就行；没写完、写错的会拦住发送，才用红色。
  const cannotSend = chipEditError !== null || rejectionText === null
  const externalMark = (
    <span
      role="img"
      aria-label={t('compose.recipient.external')}
      className="inline-flex shrink-0 text-warn"
    >
      <Globe size={14} />
    </span>
  )
  // 补全的状态：查不了，或查完了没有人。输入已经是完整地址时有「添加」那一行，不用说。
  const suggestNote =
    !focused || dismissed || trimmed === '' || dropdownOpen
      ? null
      : suggestFailed
        ? t('compose.recipient.suggestFailed')
        : !suggesting && debounced === trimmed && canonicalInput === null
          ? t('compose.recipient.noMatch')
          : null
  const rawOptionIndex = suggestions.length

  // 人多到要滚动时在栏名下面写总数。
  const [overflowing, setOverflowing] = useState(false)
  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const measure = (): void => setOverflowing(el.scrollHeight > el.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [values, directoryNames, learnedNames, editingIdx])

  return (
    <div className="folder-field-row">
      <span className="field-label">
        {label}
        {overflowing && (
          <span className="block whitespace-nowrap leading-5 tabular-nums">
            {t('compose.recipient.total', { n: values.length })}
          </span>
        )}
      </span>
      {/* 外层 relative 仅作 dropdown/popover 锚点 (无 overflow, 不裁剪浮层)。 */}
      <div className="relative min-w-0">
        {/* chip 区: 超约 3 行后内部滚动 (无上限 flex-wrap 会把整行无限撑高)。
            点击空白聚焦末尾输入, 方便直接续打新地址。 */}
        <div
          ref={wrapRef}
          className="flex items-center gap-1.5 flex-wrap max-h-[94px] overflow-y-auto scrollbar-thin"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setChipSel(null)
              inputRef.current?.focus()
            }
          }}
        >
          {values.map((addr, i) => {
            if (editingIdx === i) {
              return (
                <input
                  key={`edit-${addr}-${i}`}
                  autoFocus
                  defaultValue={addr}
                  aria-label={t('compose.recipient.editAria', { email: addr })}
                  className="h-6 w-[240px] max-w-full rounded-[var(--r-tag)] bg-transparent px-2 text-aux text-ink-fg outline-none ring-1 ring-inset ring-coral/70 aria-[invalid=true]:ring-fail"
                  aria-invalid={chipEditError !== null || undefined}
                  aria-describedby={chipEditError !== null ? errorId : undefined}
                  onBlur={(e) => commitChipEdit(i, e.target.value)}
                  onChange={() => setChipEditError(null)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    // ⌘↩ 是发送，交给撰写面板；不合法时留在框里接着改。
                    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
                      e.preventDefault()
                      if (commitChipEdit(i, e.currentTarget.value)) inputRef.current?.focus()
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      e.nativeEvent.stopImmediatePropagation()
                      setEditingIdx(null)
                      setChipEditError(null)
                    }
                  }}
                />
              )
            }
            const chip = buildChip(addr)
            const selected = chipSel === i
            return (
              // 显示名字时提示里仍带完整地址 —— 名字是显示口径，地址才是真值。
              <HoverTip
                key={`${addr}-${i}`}
                asChild
                text={[
                  chip.name ? `${chip.name} <${chip.email}>` : chip.email,
                  ...(chip.external ? [t('compose.recipient.external')] : [])
                ].join('\n')}
              >
                <Chip
                  data-recipient-chip
                  data-selected={selected || undefined}
                  leading={<RecipientAvatar name={chip.name} email={chip.email} size={16} />}
                  trailing={chip.external ? externalMark : undefined}
                  onClick={() => openDetailAt(i)}
                  bodyTabIndex={-1}
                  onRemove={() => removeAt(i)}
                  removeLabel={t('compose.recipient.removeAria', { email: chip.email })}
                  className={cn(
                    'max-w-[280px] select-none',
                    selected && 'ring-2 ring-inset ring-coral/70',
                    justAdded === addr && highlighted !== addr && 'recipient-just-added'
                  )}
                  onAnimationEnd={() => setHighlighted(addr)}
                >
                  {chip.name || chip.email}
                </Chip>
              </HoverTip>
            )
          })}
          <input
            ref={inputRef}
            // 写新邮件弹窗打开时，入场动画让上面的 autoFocus effect 落空（弹窗还处在
            // visibility: hidden）；useFocusTrap 按这个标记在弹窗可见后把焦点补到这里。
            data-autofocus={autoFocus || undefined}
            className="recipient-inline-input"
            value={input}
            placeholder={values.length === 0 ? placeholder : ''}
            onChange={(e) => {
              setInput(e.target.value)
              setMovedFor(null)
              setDismissed(false)
              setChipSel(null)
              setRejection(null)
              setSubmitted(null)
            }}
            onKeyDown={handleKey}
            onPaste={handlePaste}
            onFocus={() => setFocused(true)}
            onBlur={commitOnBlur}
            aria-label={label}
            role="combobox"
            aria-expanded={dropdownOpen}
            aria-controls={dropdownOpen ? listboxId : undefined}
            aria-activedescendant={
              dropdownOpen && highlightedIndex >= 0 && highlightedIndex < suggestions.length
                ? `${listboxId}-${suggestions[highlightedIndex]?.email}`
                : dropdownOpen && rawAddVisible && highlightedIndex === rawOptionIndex
                  ? `${listboxId}-rawadd`
                  : undefined
            }
            aria-invalid={(rejectionText ?? incompleteText ?? error ?? null) !== null || undefined}
            aria-describedby={fieldError !== null ? errorId : undefined}
            autoComplete="off"
          />
        </div>

        {fieldError !== null ? (
          <div
            id={errorId}
            role="alert"
            className={cn(
              'flex items-start gap-1.5 pt-1.5 text-aux',
              cannotSend ? 'text-fail' : 'text-ink-fg-1'
            )}
          >
            <span aria-hidden className="flex h-5 shrink-0 items-center">
              {cannotSend ? (
                <CircleAlert size={14} />
              ) : (
                <TriangleAlert size={14} className="text-warn" />
              )}
            </span>
            <span className="min-w-0">{fieldError}</span>
            {chipEditError === null &&
              rejection !== null &&
              rejection.field !== null &&
              onMoveHere !== undefined && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const { email } = rejection
                    onMoveHere(email)
                    setRejection(null)
                    setInput((prev) =>
                      prev
                        .split(/\s*[,;]\s*/)
                        .filter((part) => part !== '' && part.toLowerCase() !== email.toLowerCase())
                        .join(', ')
                    )
                  }}
                  className="-my-0.5 h-6 shrink-0 px-1.5 text-aux text-ink-fg"
                >
                  {t('compose.recipient.moveHere')}
                </Button>
              )}
          </div>
        ) : (
          suggestNote !== null && (
            <div role="status" className="pt-1.5 text-aux text-ink-fg-2">
              {suggestNote}
            </div>
          )
        )}

        {dropdownOpen && (
          <ul
            id={listboxId}
            role="listbox"
            aria-label={label}
            className="glass-pop absolute top-full left-0 mt-1 z-50 w-[344px] max-w-full max-h-[280px] overflow-y-auto py-1"
          >
            {/* 行形态（头像 · 姓名/组织 · 邮箱三段 + 命中高亮）= ./ContactSuggestRow，
                与日历与会者字段同源。这里只补 compose 独有的「外部联系人」标记。 */}
            {suggestions.map((c, idx) => (
              <ContactSuggestRow
                key={c.email}
                contact={c}
                query={debounced}
                active={idx === highlightedIndex}
                optionId={`${listboxId}-${c.email}`}
                onPick={() => selectSuggestion(c)}
                onHover={() => moveHighlight(idx)}
                badge={isExternal(c.email) ? externalMark : undefined}
              />
            ))}

            {rawAddVisible && (
              <ContactSuggestAddRow
                label={t('compose.recipient.addRaw', { email: canonicalInput })}
                hint={t('compose.recipient.addRawHint')}
                active={highlightedIndex === rawOptionIndex}
                optionId={`${listboxId}-rawadd`}
                onPick={() => pickRawAdd()}
                onHover={() => moveHighlight(rawOptionIndex)}
                icon={<PlusIcon size={15} />}
              />
            )}
          </ul>
        )}

        {detail && values[detail.index] !== undefined && (
          <RecipientDetailPopover
            contact={buildChip(values[detail.index]!)}
            anchorRect={detail.rect}
            onClose={() => setDetail(null)}
            onEdit={() => {
              setEditingIdx(detail.index)
              setChipSel(null)
            }}
            onRemove={() => removeAt(detail.index)}
          />
        )}
      </div>
      {trailing}
    </div>
  )
}
