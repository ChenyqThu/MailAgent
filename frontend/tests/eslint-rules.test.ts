// Sprint 1.7 fixtures — each non-negotiable lint rule gets one valid + one
// invalid example. ESLint's RuleTester throws on missing reports / spurious
// reports, so the assertions are implicit: if `ruleTester.run` completes,
// the rule's selector + report() match the expected outputs.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ESLint, RuleTester, type Linter, type Rule } from 'eslint'
import { afterAll, describe, expect, test } from 'vitest'

const require = createRequire(import.meta.url)
const plugin = require('../eslint-rules/index.cjs') as {
  rules: Record<
    string,
    Rule.RuleModule & { baselineFile?: string; baselineFiles?: Record<string, string[]> }
  >
}
const tsParser = (require('@electron-toolkit/eslint-config-ts') as { parser: Linter.Parser }).parser
const FRONTEND_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const baselineLib = require('../eslint-rules/lib/baseline.cjs') as {
  createBaseline(
    context: Rule.RuleContext,
    baselineFile: string
  ): {
    hit(descriptor: Rule.ReportDescriptor): void
    exit: NonNullable<Rule.RuleListener['Program:exit']>
  }
  BASELINE_MESSAGES: Record<string, string>
}

const baseTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module'
  }
})

const jsxTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } }
  }
})

// 真实 lint 用的是 typescript-eslint 的 AST；带 `as`、`!`、类型标注的用例走这个 tester。
const tsxTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 'latest',
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } }
  }
})

const NEW_TSX = 'src/shared/components/NewComp.tsx'

interface Case {
  rule: string
  tester: RuleTester
  valid: RuleTester.ValidTestCase[]
  invalid: RuleTester.InvalidTestCase[]
}

const cases: Case[] = [
  {
    rule: 'no-raw-hex',
    tester: baseTester,
    valid: [
      { code: "const c = 'bg-coral'", filename: 'src/foo.ts' },
      { code: "const c = '#0E1013'", filename: 'tailwind.config.ts' },
      { code: "const c = '#1A1E24'", filename: 'src/electron/main/index.ts' }
    ],
    invalid: [
      {
        code: "const c = '#E5654B'",
        filename: 'src/shared/components/foo.tsx',
        errors: [{ messageId: 'noHex' }]
      }
    ]
  },
  {
    rule: 'no-banned-colors',
    tester: baseTester,
    valid: [{ code: "const c = 'bg-coral/15 text-ink-fg'" }],
    invalid: [
      {
        code: "const c = 'bg-blue-500 text-purple-300'",
        errors: [{ messageId: 'banned' }, { messageId: 'banned' }]
      }
    ]
  },
  {
    rule: 'radius-from-scale',
    tester: tsxTester,
    valid: [
      { code: "const c = 'rounded-[var(--r-ctl)] rounded-full rounded-none rounded-[inherit]'", filename: NEW_TSX },
      { code: "const c = 'rounded-md rounded-lg rounded-xl'", filename: NEW_TSX },
      // 方向变体、状态前缀、同心写法。
      { code: "const c = 'rounded-l-[var(--r-card)] rounded-t-md rounded-br-none first:rounded-t-full'", filename: NEW_TSX },
      { code: "const c = 'data-[state=open]:rounded-lg [&_a]:rounded-full !rounded-md'", filename: NEW_TSX },
      { code: "const c = 'rounded-[calc(var(--r-pop)-5px)] rounded-[min(var(--r-ctl),22%)]'", filename: NEW_TSX },
      { code: "const x = <div className={cn('rounded-[var(--r-row)]', open && 'rounded-b-none')} />", filename: NEW_TSX },
      { code: 'const x = <div className={`rounded-full ${tone}`} />', filename: NEW_TSX },
      // 不是圆角类名。
      { code: "const c = 'is-rounded roundedness surrounded'", filename: NEW_TSX },
      // 行内：变量、圆形、0、读不出来的值。
      { code: "const s = { borderRadius: 'var(--r-ctl)' }", filename: NEW_TSX },
      { code: "const s = { borderRadius: 'calc(var(--r-card) - 4px)' }", filename: NEW_TSX },
      { code: "const a = { borderRadius: '50%' }; const b = { borderRadius: 999 }; const c = { borderRadius: 0 }", filename: NEW_TSX },
      { code: 'const s = { borderRadius: size }', filename: NEW_TSX },
      { code: 'const s = { radius: 7 }', filename: NEW_TSX }
    ],
    invalid: [
      { code: "const c = 'rounded px-2'", filename: NEW_TSX, errors: [{ messageId: 'offScale', data: { cls: 'rounded' } }] },
      {
        code: "const c = 'rounded-sm rounded-2xl rounded-tl-sm'",
        filename: NEW_TSX,
        errors: [{ messageId: 'offScale' }, { messageId: 'offScale' }, { messageId: 'offScale' }]
      },
      // 数值对得上也不写死。
      { code: "const c = 'rounded-[8px]'", filename: NEW_TSX, errors: [{ messageId: 'offScale' }] },
      { code: "const c = 'rounded-[4px_12px_12px_12px]'", filename: NEW_TSX, errors: [{ messageId: 'offScale' }] },
      {
        code: "const x = <div className={cn('p-1', open && 'hover:rounded-[10px]')} />",
        filename: NEW_TSX,
        errors: [{ messageId: 'offScale', data: { cls: 'rounded-[10px]' } }]
      },
      {
        code: "const x = <div className={`rounded px-2 ${accent ? 'rounded-sm' : ''}`} />",
        filename: NEW_TSX,
        errors: [{ messageId: 'offScale' }, { messageId: 'offScale' }]
      },
      { code: "const c = 'rounded-3xl'", filename: NEW_TSX, errors: [{ messageId: 'tooLarge' }] },
      { code: "const c = 'rounded-t-[24px]'", filename: NEW_TSX, errors: [{ messageId: 'tooLarge' }] },
      { code: 'const x = <div style={{ borderRadius: 8 }} />', filename: NEW_TSX, errors: [{ messageId: 'inline' }] },
      {
        code: "const s = { borderRadius: '5px 5px 0 0', borderTopLeftRadius: small ? 4 : 'var(--r-ctl)' }",
        filename: NEW_TSX,
        errors: [{ messageId: 'inline' }, { messageId: 'inline' }]
      },
      { code: 'const s: CSSProperties = { borderRadius: 10 as const }', filename: NEW_TSX, errors: [{ messageId: 'inline' }] }
    ]
  },
  {
    rule: 'no-raw-control',
    tester: tsxTester,
    valid: [
      { code: 'const x = <Button variant="ghost" onClick={go}>{label}</Button>', filename: NEW_TSX },
      { code: 'const x = <Input type="date" value={v} />', filename: NEW_TSX },
      { code: 'const x = <Popmenu.button />', filename: NEW_TSX },
      // 没有对应的统一组件。
      { code: 'const x = <input ref={ref} type="file" hidden />', filename: NEW_TSX },
      { code: "const x = <><input type={'hidden'} /><input type=\"color\" /></>", filename: NEW_TSX },
      { code: 'const x = <button type="button" />', filename: 'src/shared/components/ui/Chip.tsx' }
    ],
    invalid: [
      {
        code: 'const x = <button type="button" className={cn("row", on && "is-on")} onClick={go}>{label}</button>',
        filename: NEW_TSX,
        errors: [{ messageId: 'rawControl' }]
      },
      {
        code: 'const x = <><input value={v} /><input type={kind} /><select /><textarea /></>',
        filename: NEW_TSX,
        errors: Array.from({ length: 4 }, () => ({ messageId: 'rawControl' }))
      },
      {
        code: 'const x = <input type="checkbox" checked={on} />',
        filename: NEW_TSX,
        errors: [{ message: /<Checkbox>/ }]
      },
      { code: 'const x = <motion.button whileTap={tap} />', filename: NEW_TSX, errors: [{ messageId: 'rawControl' }] },
      // 相邻目录名不能借到 ui/ 的豁免。
      { code: 'const x = <button />', filename: 'src/shared/components/uix/A.tsx', errors: [{ messageId: 'rawControl' }] }
    ]
  },
  {
    rule: 'no-direct-ui-library',
    tester: tsxTester,
    valid: [
      { code: "import { X } from '@shared/components/icons'", filename: NEW_TSX },
      { code: "import type { LucideIcon } from 'lucide-react'", filename: NEW_TSX },
      { code: "import { type LucideIcon, type LucideProps } from 'lucide-react'", filename: NEW_TSX },
      { code: "export type { LucideIcon } from 'lucide-react'", filename: NEW_TSX },
      { code: "export { Check } from 'lucide-react'", filename: 'src/shared/components/icons/index.ts' },
      { code: "import * as P from '@radix-ui/react-popover'", filename: 'src/shared/components/ui/popover.tsx' }
    ],
    invalid: [
      // 按名字计数，类型不算。
      {
        code: "import { Check, X as Close, type LucideIcon } from 'lucide-react'",
        filename: NEW_TSX,
        errors: [{ messageId: 'lucide' }, { messageId: 'lucide' }]
      },
      { code: "import * as Dialog from '@radix-ui/react-dialog'", filename: NEW_TSX, errors: [{ messageId: 'radix' }] },
      { code: "export { Check } from 'lucide-react'", filename: NEW_TSX, errors: [{ messageId: 'lucide' }] },
      { code: "export * from '@radix-ui/react-tabs'", filename: NEW_TSX, errors: [{ messageId: 'radix' }] },
      { code: "const load = () => import('lucide-react')", filename: NEW_TSX, errors: [{ messageId: 'lucide' }] },
      // 两个库各有各的目录，不能互相借用。
      { code: "import { X } from 'lucide-react'", filename: 'src/shared/components/ui/A.tsx', errors: [{ messageId: 'lucide' }] },
      { code: "import { Slot } from '@radix-ui/react-slot'", filename: 'src/shared/components/icons/A.tsx', errors: [{ messageId: 'radix' }] }
    ]
  },
  {
    rule: 'no-gradient-bg',
    tester: baseTester,
    valid: [{ code: "const c = 'bg-ink-2 border-coral/30'" }],
    invalid: [
      {
        code: "const c = 'bg-gradient-to-tr from-blue-500 to-purple-600'",
        // gradient starter triggers first; the embedded blue/purple from-/to-
        // tokens are caught by no-banned-colors in production, but here the
        // rule under test reports the starter only.
        errors: [{ messageId: 'gradient' }]
      }
    ]
  },
  {
    rule: 'no-heavy-shadow',
    tester: baseTester,
    valid: [
      { code: "const c = 'shadow-sm'" },
      // Allowlist by path: components under /Toast or /island/ may use heavy shadows.
      {
        code: "const c = 'shadow-2xl'",
        filename: 'src/components/island/IslandFloat.tsx'
      }
    ],
    invalid: [
      {
        code: "const c = 'shadow-2xl'",
        filename: 'src/shared/components/layout/Sidebar.tsx',
        errors: [{ messageId: 'heavy' }]
      }
    ]
  },
  {
    rule: 'no-grayscale-surface',
    tester: baseTester,
    valid: [{ code: "const c = 'bg-ink-2 text-ink-fg border-ink-border'" }],
    invalid: [
      { code: "const c = 'bg-slate-800'", errors: [{ messageId: 'gray' }] },
      { code: "const c = 'text-zinc-300'", errors: [{ messageId: 'gray' }] }
    ]
  },
  {
    rule: 'no-coral-flood',
    tester: baseTester,
    valid: [
      { code: "const c = 'bg-coral/15'" },
      { code: "const c = 'bg-coral/100'" },
      { code: "const c = 'bg-coral-hover'" }
    ],
    invalid: [{ code: "const c = 'bg-coral text-white'", errors: [{ messageId: 'bare' }] }]
  },
  {
    rule: 'no-cjk-in-mono-size',
    tester: jsxTester,
    valid: [
      { code: 'const x = <span className="text-aux">未读</span>', filename: 'src/shared/components/NewComp.tsx' },
      { code: 'const x = <span className="text-meta font-mono">2 min ago</span>', filename: 'src/shared/components/NewComp.tsx' },
      { code: 'const x = <span className="text-micro">{t(\'nav.section.aiAgents\')}</span>', filename: 'src/shared/components/NewComp.tsx' },
      // 子孙自己定了字号、className 读不出来（useCjkMonoSwap）、或是自带排版的组件：不再沿用外层字号。
      { code: 'const x = <div className="text-meta"><span className="text-aux">{t(\'mailbox.inbox\')}</span></div>', filename: NEW_TSX },
      { code: 'const x = <div className="text-meta"><span className={swapCls}>{t(\'mailbox.inbox\')}</span></div>', filename: NEW_TSX },
      { code: 'const x = <div className="text-meta"><Button size="sm">{t(\'mailbox.inbox\')}</Button></div>', filename: NEW_TSX },
      // 不是 const 的变量、三元直接子节点（归 no-cjk-dynamic-t-in-mono-size）、&& 的条件一侧不算。
      { code: 'let label = t(\'mailbox.inbox\')\nconst x = <span className="text-micro">{label}</span>', filename: NEW_TSX },
      { code: 'const x = <span className="text-meta">{a ? t(\'mailbox.inbox\') : name}</span>', filename: NEW_TSX },
      { code: 'const x = <span className="text-meta">{t(\'mailbox.inbox\') && name}</span>', filename: NEW_TSX }
    ],
    invalid: [
      {
        code: 'const x = <span className="text-micro">未读</span>',
        filename: 'src/shared/components/NewComp.tsx',
        errors: [{ messageId: 'cjk' }]
      },
      {
        code: 'const x = <span className="text-meta font-mono">收件箱</span>',
        filename: 'src/shared/components/NewComp.tsx',
        errors: [{ messageId: 'cjk' }]
      },
      {
        code: 'const x = <span className="text-micro">{t(\'mailbox.inbox\')}</span>',
        filename: 'src/shared/components/NewComp.tsx',
        errors: [{ messageId: 'cjkI18n' }]
      },
      // 第二阶段：子孙元素、变量、?? / || 的叶子。
      {
        code: 'const x = <div className="text-meta"><p><span>{t(\'mailbox.inbox\')}</span></p></div>',
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkI18n' }]
      },
      {
        code: 'const x = <p className="text-meta">{ok && <span className="text-ink-fg-2">{t(\'mailbox.inbox\')}</span>}</p>',
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkI18n' }]
      },
      {
        code: 'const x = <p className="text-meta">{ok ? <>{t(\'mailbox.inbox\')} · {n}</> : null}</p>',
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkI18n' }]
      },
      {
        code: 'const x = <p className="text-meta"><HoverTip text={tip}>{a ? t(\'mailbox.inbox\') : name}</HoverTip></p>',
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkI18n' }]
      },
      {
        code: 'const label = t(\'mailbox.inbox\')\nconst x = <span className="text-micro">{label}</span>',
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkI18n' }]
      },
      {
        code: 'const label = busy ? t(\'x.y\') : t(\'mailbox.inbox\')\nconst x = <span className="text-meta">{label}</span>',
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkI18n' }]
      },
      {
        code: 'const x = <span className="text-meta">{name ?? t(\'mailbox.inbox\')}</span>',
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkI18n' }]
      },
      {
        code: 'const x = <span className="text-meta">{name || t(\'mailbox.inbox\')}</span>',
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkI18n' }]
      },
      {
        // 一个元素只报一处。
        code: 'const x = <span className="text-meta">{t(\'mailbox.inbox\')} {name ?? t(\'mailbox.inbox\')}</span>',
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkI18n' }]
      }
    ]
  },
  {
    rule: 'no-cjk-dynamic-t-in-mono-size',
    tester: jsxTester,
    valid: [
      { code: 'const x = <span className={cls}>{t(`shortcutHelp.scope.${s}`)}</span>' },
      { code: 'const x = <span className="text-aux">{t(`shortcutHelp.scope.${s}`)}</span>' },
      { code: "const x = <span className=\"text-micro\">{t('notifications.kicker')}</span>" }
    ],
    invalid: [
      {
        code: 'const x = <h3 className="text-micro font-mono">{t(`shortcutHelp.scope.${s}`)}</h3>',
        errors: [{ messageId: 'cjkDynamic' }]
      },
      {
        code: "const x = <span className=\"text-meta\">{a ? t('notifications.kicker') : t('x.y')}</span>",
        errors: [{ messageId: 'cjkDynamic' }]
      }
    ]
  },
  {
    rule: 'no-prefers-color-scheme',
    tester: baseTester,
    valid: [
      {
        code: 'const s = \'[data-theme=\\"dark\\"] { color: white }\''
      }
    ],
    invalid: [
      {
        code: "const s = '@media (prefers-color-scheme: dark) { color: white }'",
        errors: [{ messageId: 'media' }]
      }
    ]
  },
  {
    rule: 'no-transition-all',
    tester: baseTester,
    valid: [
      { code: "const c = 'transition-colors duration-fast'" },
      { code: "const c = 'transition-[opacity,transform]'" }
    ],
    invalid: [
      { code: "const c = 'transition-all duration-fast'", errors: [{ messageId: 'noTransitionAll' }] },
      { code: "const s = 'transition: all 200ms ease'", errors: [{ messageId: 'noTransitionAll' }] }
    ]
  },
  {
    rule: 'no-mailbox-literals',
    tester: baseTester,
    valid: [
      { code: "const ok = isInboxMailbox(mb)", filename: 'src/shared/components/foo.tsx' },
      { code: "const ok = mb === '收件箱'", filename: 'src/shared/lib/mailboxSemantics.ts' },
      { code: "const label = '收件箱'", filename: 'src/shared/i18n/locales/zh-CN/email.json' }
    ],
    invalid: [
      {
        code: "const isSent = mb === '已发送'",
        filename: 'src/shared/components/foo.tsx',
        errors: [{ messageId: 'noMailboxLiteral' }]
      },
      {
        code: "const isSent = ['发件箱', 'Sent Items'].includes(mb)",
        filename: 'src/shared/components/foo.tsx',
        errors: [{ messageId: 'noMailboxLiteral' }]
      }
    ]
  },
  {
    rule: 'no-banned-gsap-ease',
    tester: baseTester,
    valid: [
      { code: "gsap.to(el, { autoAlpha: 1, ease: 'standard' })" },
      { code: "gsap.to(el, { width: 0, ease: 'none' })" }
    ],
    invalid: [
      { code: "gsap.to(el, { y: 0, ease: 'bounce.out' })", errors: [{ messageId: 'bannedEase' }] },
      { code: "gsap.to(el, { scale: 1, ease: 'elastic.inOut(1, 0.3)' })", errors: [{ messageId: 'bannedEase' }] },
      { code: "gsap.to(el, { x: 0, ease: 'back.out(1.7)' })", errors: [{ messageId: 'bannedEase' }] }
    ]
  },
  {
    rule: 'no-hardcoded-locale-format',
    tester: baseTester,
    valid: [
      { code: "const s = n.toLocaleString(locale)", filename: 'src/shared/components/NewComp.tsx' },
      { code: "const s = n.toLocaleString()", filename: 'src/shared/components/NewComp.tsx' }
    ],
    invalid: [
      {
        code: "const s = count.toLocaleString('en-US')",
        filename: 'src/shared/components/NewComp.tsx',
        errors: [{ messageId: 'hardcodedLocale' }]
      },
      {
        code: "const s = d.toLocaleString('zh-CN')",
        filename: 'src/shared/components/NewComp.tsx',
        errors: [{ messageId: 'hardcodedLocale' }]
      }
    ]
  },
  // ── 交互与文案约定规则 ──────────────────────────────────────────────────────────
  // 带基线的规则对不在基线里的文件按 0 处理，所以这里的文件名都用不存在的 src/... 路径。
  {
    rule: 'no-raw-error-text',
    tester: jsxTester,
    valid: [
      // 已经翻成人话的写法：值不进别的函数调用的参数。
      { code: 'const x = <p>{describeError(err, t).message}</p>', filename: NEW_TSX },
      { code: 'const x = <p>{runErrorText(run.last_error, t)}</p>', filename: NEW_TSX },
      // 保存在 state 里的 DescribedError。
      { code: 'const x = <p>{saveError.message}</p>', filename: NEW_TSX },
      { code: 'try { f() } catch (e) { setError(describeError(e, t)) }', filename: NEW_TSX },
      { code: 'try { f() } catch (e) { setSaveError(describeError(e, t).message) }', filename: NEW_TSX },
      { code: 'setJobError(described.message)', filename: NEW_TSX },
      // 原文只进复制详情 / 技术详情。
      { code: 'const x = <CopyDetailsButton details={run.last_error} />', filename: NEW_TSX },
      { code: 'const x = <TechnicalDetails>{run.last_error}</TechnicalDetails>', filename: NEW_TSX },
      {
        code: "try { f() } catch (e) { toastFailure({ title: t('x'), error: e, t, details: e.message }) }",
        filename: NEW_TSX
      },
      { code: 'try { f() } catch (e) { console.error(e.message) }', filename: NEW_TSX },
      // 正文里的 X.error 不按名字禁，只有 title / aria-label 里才算把错误对象当文字。
      { code: 'const x = <span>{form.error}</span>', filename: NEW_TSX },
      // 不是 catch 到的错误对象：entry.message 是正常业务字段。
      { code: 'const x = <li>{entry.message}</li>', filename: NEW_TSX },
      {
        code: 'try { f() } catch (err) { setError(err.message) }',
        filename: 'src/shared/lib/describeError.ts'
      }
    ],
    invalid: [
      // 死信的 sync_error、DavMail 的 last_oauth_error 也是后端原文。
      {
        code: 'const x = <td>{item.sync_error}</td>',
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: 'const x = <pre>{status.last_oauth_error}</pre>',
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: 'try { f() } catch (e) { setError(e.message) }',
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: 'try { f() } catch (e) { setDownloadError(e instanceof Error ? e.message : String(e)) }',
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: "const x = <p>{view.error?.message || t('chat.unknownError')}</p>",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: 'const x = <span title={run.error}>!</span>',
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: 'const x = <span title={String(dispatch.error.code)}>!</span>',
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: 'const x = <HoverTip text={fields.last_error}><i /></HoverTip>',
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: 'save().catch((error) => setErr(errText(error)))',
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: 'useMutation({ mutationFn: save, onError: (err) => setSaveMsg(err.message.trim()) })',
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      // 单跳别名。
      {
        code: 'const errorDetail = toolErrorDetail(result); const x = <div>{errorDetail}</div>',
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: "const message = typeof msg.message === 'string' ? msg.message : fallback; setErrorMessage(message)",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: "toastError(t('x.failed'), errorMessage(err))",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: "toastFailure({ title: t('x.failed'), error: null, t, detail: res?.error?.message ?? null })",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: "setJsonError(t('x.parseError', { message: errorMessage(err) }))",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: "const x = <li>{item.errors?.length ? ` — ${item.errors.join('; ')}` : ''}</li>",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      }
    ]
  },
  {
    rule: 'no-raw-error-text',
    tester: tsxTester,
    valid: [
      {
        code: 'try { f() } catch (e) { setError(describeError(e as Error, t).message) }',
        filename: NEW_TSX
      }
    ],
    invalid: [
      {
        code: 'try { f() } catch (e: unknown) { setError((e as Error).message) }',
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      },
      {
        code: 'const x = <p>{run.last_error!}</p>',
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorText' }]
      }
    ]
  },
  {
    rule: 'failure-toast-exit',
    tester: baseTester,
    valid: [
      // 只有静态文案、手里没有错误对象。
      { code: "toastError(t('common.copyFailed'))", filename: NEW_TSX },
      { code: "toastError(t('x.failed'), errorText('env_write_failed'))", filename: NEW_TSX },
      { code: "toastFailure({ title: t('x.failed'), error: err, t })", filename: NEW_TSX },
      { code: "rows.push({ variant: 'info', title: 'x' })", filename: NEW_TSX },
      {
        code: "get().push({ variant: 'error', title, detail })",
        filename: 'src/shared/state/toast.ts'
      }
    ],
    invalid: [
      {
        code: "toastError(t('x.failed'), describeError(e, t).message)",
        filename: NEW_TSX,
        errors: [{ messageId: 'toastErrorWithError' }]
      },
      {
        code: "toastError(t('x.failed'), matterWriteErrorText(e, t))",
        filename: NEW_TSX,
        errors: [{ messageId: 'toastErrorWithError' }]
      },
      {
        code: "toastError(t('x.failed'), hintOf(err) ?? gatewayErrorText(err, t))",
        filename: NEW_TSX,
        errors: [{ messageId: 'toastErrorWithError' }]
      },
      {
        code: "useToastStore.getState().push({ variant: 'error', title: t('x.partial'), ttlMs: 5000 })",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawErrorPush' }]
      }
    ]
  },
  {
    rule: 'mutation-trigger-needs-pending',
    tester: jsxTester,
    valid: [
      // 五种豁免：同文件乐观 mutation、带 onMutate、名单里的乐观 hook、先关宿主、已经绑了进行中状态。
      {
        code: 'const m = useOptimisticMutation({}); const x = <button onClick={() => m.mutate()}>go</button>',
        filename: NEW_TSX
      },
      {
        code: 'const m = useMutation({ mutationFn: f, onMutate: g }); const x = <button onClick={() => m.mutate()}>go</button>',
        filename: NEW_TSX
      },
      {
        code: 'const dismiss = useReplyDismiss(); const x = <button onClick={() => dismiss.mutate(id)}>x</button>',
        filename: NEW_TSX
      },
      {
        code: 'const m = useMutation({}); const x = <button onClick={() => { setConfirmOpen(false); m.mutate() }}>ok</button>',
        filename: NEW_TSX
      },
      {
        code: 'const m = useMutation({}); const x = <Button pending={m.isPending} onClick={() => m.mutate()}>save</Button>',
        filename: NEW_TSX
      },
      {
        code: 'const m = useMutation({}); const x = <button disabled={saving} onClick={() => m.mutate()}><Loader2 /></button>',
        filename: NEW_TSX
      },
      {
        code: 'const m = useMutation({}); const x = <Select value={pendingValue(m, server)} onValueChange={(v) => m.mutate(v)} />',
        filename: NEW_TSX
      },
      // 正在执行的按钮：文字随 isPending 切换、或自己转圈，都算有指示。
      {
        code: "const m = useMutation({}); const x = <button disabled={m.isPending} onClick={() => m.mutate()}>{m.isPending ? t('a') : t('b')}</button>",
        filename: NEW_TSX
      },
      {
        code: "const m = useMutation({}); const x = <button disabled={m.isPending} onClick={() => m.mutate()}><RefreshCw className=\"animate-spin\" /></button>",
        filename: NEW_TSX
      },
      // 只禁用、不执行的兄弟按钮不在范围内；handler 来自 props 的看不到 mutate，也不判。
      {
        code: 'const m = useMutation({}); const x = <button disabled={m.isPending} onClick={onCancel}>cancel</button>',
        filename: NEW_TSX
      },
      { code: 'const x = <button onClick={props.onRemove}>x</button>', filename: NEW_TSX }
    ],
    invalid: [
      {
        code: 'const unlink = useMutation({}); const x = <button onClick={() => unlink.mutate()}>x</button>',
        filename: NEW_TSX,
        errors: [{ messageId: 'noPendingBinding' }]
      },
      // 往下追两层同文件函数。
      {
        code: 'const m = useMutation({}); function save() { m.mutateAsync() } const onSave = useCallback(() => save(), []); const x = <CardAction onClick={onSave}>x</CardAction>',
        filename: NEW_TSX,
        errors: [{ messageId: 'noPendingBinding' }]
      },
      {
        code: 'const m = useMutation({}); const x = <Switch checked={on} onCheckedChange={(v) => m.mutate(v)} />',
        filename: NEW_TSX,
        errors: [{ messageId: 'noPendingBinding' }]
      },
      {
        code: "const m = useMutation({}); const x = <button disabled={m.isPending} onClick={() => m.mutate()}>{t('save')}</button>",
        filename: NEW_TSX,
        errors: [{ messageId: 'actingButtonNoIndicator' }]
      },
      {
        code: "const del = useMutation({}); const canDelete = ok && !del.isPending; const x = <button disabled={!canDelete} onClick={() => del.mutate()}><Trash2 />{t('delete')}</button>",
        filename: NEW_TSX,
        errors: [{ messageId: 'actingButtonNoIndicator' }]
      }
    ]
  },
  {
    rule: 'no-cjk-literal-in-jsx',
    tester: jsxTester,
    valid: [
      { code: "const x = <span>{t('a.b')}</span>", filename: NEW_TSX },
      // t() 的键和默认值不看，callee 是 *.t 的也一样（CalendarErrorBoundary 的写法）。
      { code: "const x = <span>{t('a.b', '中文默认值')}</span>", filename: NEW_TSX },
      { code: "const x = <p>{i18n.t('calendar.errorBoundary.title', '日历出错了')}</p>", filename: NEW_TSX },
      { code: "const x = <p>{this.props.t('a.b', { defaultValue: '默认值' })}</p>", filename: NEW_TSX },
      // 比较表达式、JSX 之外的字符串不看。
      { code: "const x = <span>{mailbox === '收件箱' ? a : b}</span>", filename: NEW_TSX },
      { code: "const label = '未命名'; const x = <span>{label}</span>", filename: NEW_TSX },
      { code: "const x = <span>{names.join(', ')} · 3</span>", filename: NEW_TSX },
      { code: "const s = '中文'", filename: 'src/shared/lib/x.ts' },
      {
        code: 'const x = <h1>欢迎使用</h1>',
        filename: 'src/electron/renderer/onboarding/wizard/StepX.tsx'
      },
      { code: 'const x = <h1>架构</h1>', filename: 'src/web/LandingPage.tsx' },
      { code: 'const x = <h1>示例</h1>', filename: 'src/shared/components/dev/Showcase.tsx' }
    ],
    invalid: [
      {
        code: 'const x = <span>草稿已创建</span>',
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkLiteral' }]
      },
      {
        code: 'const x = <CardFrame title="回复草稿" />',
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkLiteral' }]
      },
      {
        code: "const x = <span>{data.userEdited ? '（含你的修改）' : ''}</span>",
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkLiteral' }]
      },
      {
        code: "const x = <span>{hit.subject || '(无主题)'}</span>",
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkLiteral' }]
      },
      // 只有全角标点也算：英文界面会显示成「Name：」。
      {
        code: "const x = <span>{`${t('card.name')}：`}</span>",
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkLiteral' }]
      },
      {
        code: "const x = <Row value={data.to.join('，')} />",
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkLiteral' }]
      },
      {
        code: "const x = <span>{names.slice(0, 3).join('、')}</span>",
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkLiteral' }]
      },
      {
        code: "const x = <span title={`${label}：${value}`}>{value}</span>",
        filename: NEW_TSX,
        errors: [{ messageId: 'cjkLiteral' }]
      }
    ]
  },
  {
    rule: 'no-raw-enum-on-screen',
    tester: jsxTester,
    valid: [
      { code: 'const s = t(`matters.status.${status}`)', filename: NEW_TSX },
      {
        code: "const s = t(`matters.status.${status}`, { defaultValue: t('common.unknownValue') })",
        filename: NEW_TSX
      },
      { code: "const s = enumLabel(t, 'matters.status', status, { onUnknown: 'generic' }).text", filename: NEW_TSX },
      { code: 'const x = <span>{actionTypeLabel(block.ai_action, t)}</span>', filename: NEW_TSX },
      { code: 'const x = <span title={row.toolName}>{toolTitle(row.toolName, t).text}</span>', filename: NEW_TSX },
      // 原值放在 code / pre / 技术详情里是正当的。
      { code: 'const x = <code>{row.toolName}</code>', filename: NEW_TSX },
      { code: 'const x = <pre>{pending.toolName}{JSON.stringify(input)}</pre>', filename: NEW_TSX },
      { code: 'const x = <TechnicalDetails><p>{run.agent_id}</p></TechnicalDetails>', filename: NEW_TSX },
      // 错误类字段归 no-raw-error-text；泛词（status、code、target）不在名单里。
      { code: 'const x = <span>{entry.error_code}</span>', filename: NEW_TSX },
      { code: 'const x = <span>{row.status}</span>', filename: NEW_TSX },
      { code: 'const x = <span>{envKey}</span>', filename: 'src/shared/components/dev/Showcase.tsx' }
    ],
    invalid: [
      {
        code: 'const s = t(`matters.status.${matter.status}`, { defaultValue: matter.status })',
        filename: NEW_TSX,
        errors: [{ messageId: 'echoFallback' }]
      },
      {
        code: 'const s = t(`matters.health.${String(raw)}`, { defaultValue: String(raw) })',
        filename: NEW_TSX,
        errors: [{ messageId: 'echoFallback' }]
      },
      {
        code: 'const s = i18n.t(`agents.cadence.${cadence}`, cadence)',
        filename: NEW_TSX,
        errors: [{ messageId: 'echoFallback' }]
      },
      {
        code: 'const x = <span>{row.toolName}</span>',
        filename: NEW_TSX,
        errors: [{ messageId: 'internalName' }]
      },
      {
        code: 'const x = <span>· {block.ai_action}</span>',
        filename: NEW_TSX,
        errors: [{ messageId: 'internalName' }]
      },
      {
        code: 'const x = <b>{agentNames[agentId] || agentId}</b>',
        filename: NEW_TSX,
        errors: [{ messageId: 'internalName' }]
      },
      {
        code: 'const x = <span>{titleKey === null ? item.tool_name : t(titleKey)}</span>',
        filename: NEW_TSX,
        errors: [{ messageId: 'internalName' }]
      },
      {
        code: 'const x = <span>{`  ${data.agentId}`}</span>',
        filename: NEW_TSX,
        errors: [{ messageId: 'internalName' }]
      }
    ]
  },
  {
    rule: 'refetch-says-reload',
    tester: jsxTester,
    valid: [
      { code: "const x = <Button onClick={() => void q.refetch()}>{t('common.reload')}</Button>", filename: NEW_TSX },
      // 跨文件传进来的 onRetry 可能真是重新执行动作，不判。
      { code: "const x = <Button onClick={onRetry}>{t('common.retry')}</Button>", filename: NEW_TSX },
      { code: "const x = <Button onClick={() => upload.retry(id)}>{t('common.retry')}</Button>", filename: NEW_TSX },
      // 同文件里传进去的是重新执行动作，子组件写「重试」没错。
      {
        code: "function Err({ onRetry }) { return <button onClick={onRetry}>{t('common.retry')}</button> }\nconst x = <Err onRetry={() => upload.retry(id)} />",
        filename: NEW_TSX
      }
    ],
    invalid: [
      // prop 叫 onReload：它就是重新读数据。
      {
        code: "function PeekError({ onReload }) { return <button onClick={onReload}>{t('common.retry')}</button> }",
        filename: NEW_TSX,
        errors: [{ messageId: 'refetchSaysRetry' }]
      },
      // 名字以 reload 开头（只重拉读失败的几路，如今日页的 reloadFailed）。
      {
        code: "const x = <Button onClick={reloadFailed}>{t('common.retry')}</Button>",
        filename: NEW_TSX,
        errors: [{ messageId: 'refetchSaysRetry' }]
      },
      {
        code: "const x = <Button onClick={() => sections.reloadFailed()}>{t('common.retry')}</Button>",
        filename: NEW_TSX,
        errors: [{ messageId: 'refetchSaysRetry' }]
      },
      // 同一个文件里把 refetch 经 onRetry 传给子组件，子组件的按钮写「重试」。
      {
        code: "function Err({ onRetry }) { return <button onClick={() => onRetry()}>{t('common.retry')}</button> }\nconst x = <Err onRetry={q.refetch} />",
        filename: NEW_TSX,
        errors: [{ messageId: 'refetchSaysRetry' }]
      },
      {
        code: "const Err = memo(function Err(props) { return <button onClick={props.onRetry}>{t('common.retry')}</button> })\nconst x = <Err onRetry={() => void refetchList()} />",
        filename: NEW_TSX,
        errors: [{ messageId: 'refetchSaysRetry' }]
      },
      {
        code: "const x = <Button onClick={() => void q.refetch()}>{t('common.retry')}</Button>",
        filename: NEW_TSX,
        errors: [{ messageId: 'refetchSaysRetry' }]
      },
      {
        code: "const x = <button type=\"button\" onClick={refetch}><RefreshCw />{t('common.retry')}</button>",
        filename: NEW_TSX,
        errors: [{ messageId: 'refetchSaysRetry' }]
      },
      {
        code: "const x = <button onClick={() => { void refetchDetail() }}>{t('common.retry')}</button>",
        filename: NEW_TSX,
        errors: [{ messageId: 'refetchSaysRetry' }]
      }
    ]
  },
  {
    rule: 'no-raw-shortcut-key',
    tester: jsxTester,
    valid: [
      // 不带修饰键的激活、关闭、导航键。
      { code: "function onKey(e) { if (e.key === 'Enter' || e.key === ' ') open() }", filename: NEW_TSX },
      { code: "function onKey(e) { if (e.key === 'Escape' && !e.shiftKey) close() }", filename: NEW_TSX },
      { code: "function onKey(e) { switch (e.key) { case 'ArrowDown': next(); break; case 'Home': first() } }", filename: NEW_TSX },
      // 平台约定的打开右键菜单。
      {
        code: "function onKey(e) { if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) openMenu() }",
        filename: NEW_TSX
      },
      // 输入框自己的编辑键：直接写在 onKeyDown 上，或被它引用。
      {
        code: "const x = <input onKeyDown={(e) => { if (e.key === 'Backspace' && e.metaKey) clear() }} />",
        filename: NEW_TSX
      },
      {
        code: "const onKey = (e) => { if (e.key === ',' || e.key === ';') commit() }; const x = <RecipientField onKeyDown={onKey} />",
        filename: NEW_TSX
      },
      {
        code: "const onKey = useCallback((e) => { if (e.key === 'Backspace') pop() }, []); const x = <textarea onKeyDown={(e) => onKey(e)} />",
        filename: NEW_TSX
      },
      // 不是键盘事件对象。
      { code: "if (item.key === 'a') pick()", filename: NEW_TSX },
      {
        code: "function onKey(e) { if (e.key === 'k' && e.metaKey) open() }",
        filename: 'src/shared/hooks/useShortcut.ts'
      }
    ],
    invalid: [
      {
        code: "function onKey(e) { if (e.key === 'r' || e.key === 'R') rotate() }",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawShortcutKey' }, { messageId: 'rawShortcutKey' }]
      },
      {
        code: "const isSubmit = (event) => event.key === 'Enter' && (event.metaKey || event.ctrlKey)",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawShortcutKey' }]
      },
      {
        code: "function onKey(evt) { const mod = evt.metaKey || evt.ctrlKey; if (evt.key === 'Enter' && mod) send() }",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawShortcutKey' }]
      },
      {
        code: "function onKey(e) { switch (e.key) { case 'Delete': remove(); break; case 'Enter': open() } }",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawShortcutKey' }]
      },
      {
        code: "function onKey(e) { if (['+', '='].includes(e.key)) zoomIn() }",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawShortcutKey' }]
      },
      {
        code: "function onKey(e) { if (e.nativeEvent.key === 'F2') rename() }",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawShortcutKey' }]
      },
      // 挂在普通元素上的 handler 不享受输入框豁免。
      {
        code: "const onKey = (e) => { if (e.key === 'Delete') remove() }; const x = <div onKeyDown={onKey} />",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawShortcutKey' }]
      }
    ]
  },
  {
    rule: 'no-raw-shortcut-key',
    tester: tsxTester,
    valid: [
      // 参数类型标明是输入框事件。
      {
        code: "function onKey(e: React.KeyboardEvent<HTMLInputElement>) { if (e.key === ',') commit() }",
        filename: NEW_TSX
      }
    ],
    invalid: [
      {
        code: "function onKey(e: React.KeyboardEvent<HTMLDivElement>) { if (e.key === 'Backspace' && (e.metaKey || e.ctrlKey)) remove() }",
        filename: NEW_TSX,
        errors: [{ messageId: 'rawShortcutKey' }]
      }
    ]
  },
  {
    rule: 'no-literal-shortcut-text',
    tester: jsxTester,
    valid: [
      { code: 'const x = <Kbd shortcut="composeSend" />', filename: NEW_TSX },
      { code: 'const x = <HoverTip shortcut="composeNew"><button /></HoverTip>', filename: NEW_TSX },
      { code: 'const s = formatShortcut(def.display)', filename: NEW_TSX },
      { code: "const display = '⌘K'", filename: 'src/shared/keymap.ts' },
      { code: "const prompt = 'Press ⌘K to search'", filename: 'src/ai-gateway/prompts/x.ts' }
    ],
    invalid: [
      {
        code: "const s = shortcutDisplay('commandPalette') ?? '⌘K'",
        filename: NEW_TSX,
        errors: [{ messageId: 'literalGlyph' }]
      },
      {
        code: "const x = <button title={`${t('chat.composer.send')} (⌘↩)`} />",
        filename: NEW_TSX,
        errors: [{ messageId: 'literalGlyph' }]
      },
      { code: 'const x = <kbd>⇧E</kbd>', filename: NEW_TSX, errors: [{ messageId: 'literalGlyph' }] },
      // formatShortcut 的字面量和 keys 属性各报一次，不重复报里面的 ⌘。
      {
        code: "const s = formatShortcut('⇧←')",
        filename: NEW_TSX,
        errors: [{ messageId: 'formatLiteral' }]
      },
      {
        code: 'const x = <Kbd keys="⌘⌫" />',
        filename: NEW_TSX,
        errors: [{ messageId: 'keysLiteral' }]
      },
      {
        code: "const x = <KbdHint keys={'Esc'} />",
        filename: NEW_TSX,
        errors: [{ messageId: 'keysLiteral' }]
      }
    ]
  },
  {
    rule: 'no-build-target-probe',
    tester: baseTester,
    valid: [
      { code: 'if (caps.nativeFiles) open()', filename: NEW_TSX },
      { code: "const web = import.meta.env.VITE_BUILD_TARGET === 'web'", filename: 'src/shared/lib/caps.ts' },
      { code: 'const web = isWebBuild()', filename: 'src/shared/keymap.ts' },
      { code: 'export function isWebBuild() { return false }', filename: 'src/shared/lib/buildTarget.ts' },
      // 选通道（IPC 还是 HTTP）不是判断能力；组件目录之外也不管。
      { code: 'if (canInvokeElectronIpc()) invoke()', filename: 'src/shared/components/library/libraryIpc.ts' },
      { code: 'if (canInvokeElectronIpc()) invoke()', filename: 'src/shared/state/restart.ts' },
      {
        code: "if (process.env.VITE_BUILD_TARGET === 'web') skip()",
        filename: 'src/electron/renderer/onboarding/branches.tsx'
      }
    ],
    invalid: [
      {
        code: "const web = env?.VITE_BUILD_TARGET === 'web'",
        filename: NEW_TSX,
        errors: [{ messageId: 'envProbe' }]
      },
      {
        code: 'const canOpen = !isWebBuild()',
        filename: NEW_TSX,
        errors: [{ messageId: 'isWebBuildCall' }]
      },
      {
        code: 'function resolveBuildTarget() { return undefined }',
        filename: NEW_TSX,
        errors: [{ messageId: 'localCopy' }]
      },
      {
        code: 'const isWebBuild = () => false',
        filename: NEW_TSX,
        errors: [{ messageId: 'localCopy' }]
      },
      {
        code: 'const icon = canInvokeElectronIpc() ? ExternalLink : Download',
        filename: 'src/shared/components/library/FilePreviewX.tsx',
        errors: [{ messageId: 'ipcProbe' }]
      }
    ]
  },
  {
    rule: 'no-title-on-interactive',
    tester: jsxTester,
    valid: [
      // 非交互元素照常可以用 title（截断全文、日期）。
      { code: 'const x = <span title={fullName}>{shortName}</span>', filename: NEW_TSX },
      // 截断镜像：title 和子树里的 {expr} 是同一个表达式。
      { code: 'const x = <button title={tab.title}><span>{tab.title}</span></button>', filename: NEW_TSX },
      { code: 'const x = <button title={undefined}>go</button>', filename: NEW_TSX },
      { code: 'const x = <div role="separator" title="drag" onMouseDown={start} />', filename: NEW_TSX },
      { code: 'const x = <div tabIndex={-1} title={hint} />', filename: NEW_TSX },
      // 自定义组件的 title 是它自己的 prop；只有名单里的组件（默认 Button）算。
      { code: 'const x = <Card title="Settings" onClick={open} />', filename: NEW_TSX },
      { code: 'const x = <button {...rest}>go</button>', filename: NEW_TSX },
      { code: "const x = <HoverTip text={t('a.b')} shortcut=\"navToggle\" asChild><button>go</button></HoverTip>", filename: NEW_TSX },
      { code: 'const x = <button title="x">go</button>', filename: 'src/shared/components/dev/Showcase.tsx' }
    ],
    invalid: [
      {
        code: "const x = <button title={t('a.b')}>go</button>",
        filename: NEW_TSX,
        errors: [{ messageId: 'titleOnInteractive' }]
      },
      {
        code: 'const x = <Button title="Save">save</Button>',
        filename: NEW_TSX,
        errors: [{ messageId: 'titleOnInteractive' }]
      },
      {
        code: 'const x = <div role="tab" title={label}>{icon}</div>',
        filename: NEW_TSX,
        errors: [{ messageId: 'titleOnInteractive' }]
      },
      {
        code: 'const x = <li onClick={open} title={label}><Icon /></li>',
        filename: NEW_TSX,
        errors: [{ messageId: 'titleOnInteractive' }]
      },
      {
        code: 'const x = <div tabIndex={0} title={label} />',
        filename: NEW_TSX,
        errors: [{ messageId: 'titleOnInteractive' }]
      },
      {
        code: 'const x = <Pill title={label} />',
        filename: NEW_TSX,
        options: [{ components: ['Pill'] }],
        errors: [{ messageId: 'titleOnInteractive' }]
      },
      // 带键位的 title 是另一档（零容忍）。
      {
        code: "const x = <button title={shortcutHint(label, 'navToggle')}>go</button>",
        filename: NEW_TSX,
        errors: [{ messageId: 'shortcutInTitle' }]
      },
      {
        code: "const x = <button title={`${label} · ${formatShortcut('←')}`}>go</button>",
        filename: NEW_TSX,
        errors: [{ messageId: 'shortcutInTitle' }]
      },
      {
        code: "const x = <button title={tip(t('matters.actions.archive'), 'mattersArchive')}>go</button>",
        filename: NEW_TSX,
        errors: [{ messageId: 'shortcutInTitle' }]
      },
      {
        code: 'const x = <button title="Send (⌘↩)">go</button>',
        filename: NEW_TSX,
        errors: [{ messageId: 'shortcutInTitle' }]
      }
    ]
  },
  {
    rule: 'icon-button-needs-tip',
    tester: jsxTester,
    valid: [
      { code: "const x = <HoverTip text={t('a.b')} asChild><button><Pencil /></button></HoverTip>", filename: NEW_TSX },
      { code: 'const x = <Tooltip><TooltipTrigger asChild><button><Info /></button></TooltipTrigger></Tooltip>', filename: NEW_TSX },
      // 触发器先存进变量，再放进 HoverTip。
      {
        code: "const trigger = open ? <button aria-label='m'><Brand /></button> : <button>{label}</button>; const x = <HoverTip text={label}>{trigger}</HoverTip>",
        filename: NEW_TSX
      },
      // 纯关闭按钮不要求。
      { code: 'const x = <button aria-label="close"><X size={14} /></button>', filename: NEW_TSX },
      { code: 'const x = <button aria-label="close"><ReportIcon name="x" size={16} /></button>', filename: NEW_TSX },
      { code: "const x = <button><Pencil />{t('common.edit')}</button>", filename: NEW_TSX },
      { code: 'const x = <button><Pencil /> Edit</button>', filename: NEW_TSX },
      { code: 'const x = <button aria-describedby="hint"><Pencil /></button>', filename: NEW_TSX },
      // title 由 no-title-on-interactive 管；{...props} 里可能带着提示。
      { code: 'const x = <button title="edit"><Pencil /></button>', filename: NEW_TSX },
      { code: 'const x = <button {...props}><Pencil /></button>', filename: NEW_TSX },
      { code: 'const x = <button><Kbd shortcut="navToggle" /></button>', filename: NEW_TSX },
      { code: 'const x = <button><Pencil /></button>', filename: 'src/shared/components/dev/Showcase.tsx' }
    ],
    invalid: [
      {
        code: 'const x = <button aria-label="edit"><Pencil size={13} /></button>',
        filename: NEW_TSX,
        errors: [{ messageId: 'iconButtonNeedsTip' }]
      },
      {
        code: 'const x = <button>{open ? <ChevronDown /> : <ChevronRight />}</button>',
        filename: NEW_TSX,
        errors: [{ messageId: 'iconButtonNeedsTip' }]
      },
      {
        code: 'const x = <button><svg viewBox="0 0 8 8"><path /></svg></button>',
        filename: NEW_TSX,
        errors: [{ messageId: 'iconButtonNeedsTip' }]
      },
      {
        code: 'const x = <button><X /><Check /></button>',
        filename: NEW_TSX,
        errors: [{ messageId: 'iconButtonNeedsTip' }]
      },
      {
        code: "const trigger = <button aria-label='m'><Brand /></button>; const x = <div>{trigger}</div>",
        filename: NEW_TSX,
        errors: [{ messageId: 'iconButtonNeedsTip' }]
      },
      // JSX 注释不是可见内容，不能让图标按钮逃过检查。
      {
        code: 'const x = <button aria-label="edit">{/* edit */}<Pencil /></button>',
        filename: NEW_TSX,
        errors: [{ messageId: 'iconButtonNeedsTip' }]
      }
    ]
  },
  {
    rule: 'no-adhoc-scrim',
    tester: jsxTester,
    valid: [
      { code: 'const x = <div className="fixed inset-0 bg-black/40" />', filename: NEW_TSX },
      // 只拦冒泡的 handler 不是「点遮罩关闭」。
      { code: 'const x = <div className="fixed inset-0" onClick={(e) => e.stopPropagation()} />', filename: NEW_TSX },
      { code: 'const x = <button className="backdrop-blur-sm" onClick={open} />', filename: NEW_TSX },
      { code: 'const x = <div className="fixed bottom-4 right-4" onClick={open} />', filename: NEW_TSX },
      { code: 'const x = <OverlayScrim dismiss="free" onDismiss={close} className="z-50"><Card /></OverlayScrim>', filename: NEW_TSX },
      {
        code: 'const x = <div className="fixed inset-0" onClick={close} />',
        filename: 'src/shared/components/ui/OverlayScrim.tsx'
      }
    ],
    invalid: [
      {
        code: 'const x = <div className="fixed inset-0 z-[90]" aria-hidden="true" onClick={onClose} />',
        filename: NEW_TSX,
        errors: [{ messageId: 'adhocScrim' }]
      },
      {
        code: "const x = <div className={cn('fixed inset-0 bg-black/40', open && 'opacity-100')} onMouseDown={(e) => { if (e.target === e.currentTarget) close() }} />",
        filename: NEW_TSX,
        errors: [{ messageId: 'adhocScrim' }]
      },
      {
        code: 'const x = <div className="nav-scrim" onClick={() => setDrawerOpen(false)} />',
        filename: NEW_TSX,
        errors: [{ messageId: 'adhocScrim' }]
      },
      {
        code: 'const x = <button className="modal-backdrop" onPointerDown={close} />',
        filename: NEW_TSX,
        errors: [{ messageId: 'adhocScrim' }]
      }
    ]
  },
  {
    rule: 'no-literal-motion-timing',
    tester: tsxTester,
    valid: [
      // 值为 0（减少动效分支）、引用令牌的标识符与成员访问、非数字字面量都放过。
      { code: 'const a = { duration: 0, delay: 0, stagger: 0 }', filename: NEW_TSX },
      { code: 'const a = { duration: DUR.base, delay: DUR.fast * 2 }', filename: NEW_TSX },
      { code: 'const a = { duration: MOTION_TOKENS.arm.duration / 1000 }', filename: NEW_TSX },
      { code: 'const a = { duration: reduced ? 0 : DUR.base }', filename: NEW_TSX },
      { code: 'const a = { duration: d, stagger: n }', filename: NEW_TSX },
      { code: 'const a = { ...SPRING_PANEL, stiffness: s }', filename: NEW_TSX },
      { code: 'const a = { transition: SPRING_LAYOUT }', filename: NEW_TSX },
      { code: 'const a = { ease: EASE_OUT }', filename: NEW_TSX },
      { code: "const a = { ease: 'standard' }", filename: NEW_TSX },
      { code: "const a = { ease: [a, b, c, d] }", filename: NEW_TSX },
      { code: 'const a = { ease: [] }', filename: NEW_TSX },
      // 配置里的具名类、零值类、与时长无关的同前缀类。
      {
        code: 'const x = <div className="transition-colors duration-fast ease-standard" />',
        filename: NEW_TSX
      },
      { code: 'const x = <div className="duration-base delay-0 duration-[0ms]" />', filename: NEW_TSX },
      { code: 'const x = <div className="motion-reduce:duration-0 data-delay-200" />', filename: NEW_TSX },
      { code: "const c = cn('duration-slow', open && 'ease-standard')", filename: NEW_TSX },
      { code: "import x from './delay-200'", filename: NEW_TSX },
      // 样式字符串里没有时间值，或时间为 0，或取自变量。
      { code: "const a = { transition: 'none' }", filename: NEW_TSX },
      { code: "const a = { transition: 'opacity 0s', animationDelay: '0ms' }", filename: NEW_TSX },
      { code: 'const a = { transition: `opacity ${DUR.base}s` }', filename: NEW_TSX },
      { code: "const a = { animation: 'pulse-crit var(--dur) infinite' }", filename: NEW_TSX },
      // 计算属性名读不出来，放过。
      { code: 'const a = { [key]: 0.3 }', filename: NEW_TSX },
      // 与动效无关的同名属性无法从语法上区分，只要值不是上面要拦的形态就不报。
      { code: "const a = { duration: '30 min', mass: kg }", filename: NEW_TSX }
    ],
    invalid: [
      {
        code: 'const a = { duration: 0.3, delay: 0.1, stagger: 0.04, repeatDelay: 2 }',
        filename: NEW_TSX,
        errors: [
          { messageId: 'literalTiming', data: { key: 'duration' } },
          { messageId: 'literalTiming', data: { key: 'delay' } },
          { messageId: 'literalTiming', data: { key: 'stagger' } },
          { messageId: 'literalTiming', data: { key: 'repeatDelay' } }
        ]
      },
      {
        code: 'const a = { staggerChildren: 0.05, delayChildren: 0.2 }',
        filename: NEW_TSX,
        errors: [{ messageId: 'literalTiming' }, { messageId: 'literalTiming' }]
      },
      // 带 `as const`、负号、字符串键。
      {
        code: "const a = { duration: 0.3 as const, 'delay': -0.1 }",
        filename: NEW_TSX,
        errors: [{ messageId: 'literalTiming' }, { messageId: 'literalTiming' }]
      },
      {
        code: "const x = <motion.div transition={{ duration: 0.2 }} animate={{ opacity: 1 }} />",
        filename: NEW_TSX,
        errors: [{ messageId: 'literalTiming' }]
      },
      {
        code: "gsap.to(el, { x: 10, duration: 0.4, ease: 'standard' })",
        filename: NEW_TSX,
        errors: [{ messageId: 'literalTiming' }]
      },
      // 内联弹簧：数字字面量一律报，包括 0。
      {
        code: "const a = { type: 'spring', stiffness: 400, damping: 30, mass: 0.5 }",
        filename: NEW_TSX,
        errors: [
          { messageId: 'literalSpring', data: { key: 'stiffness' } },
          { messageId: 'literalSpring', data: { key: 'damping' } },
          { messageId: 'literalSpring', data: { key: 'mass' } }
        ]
      },
      // 内联曲线：数字数组、cubic-bezier 字符串。
      {
        code: 'const a = { ease: [0.4, 0, 0.2, 1] }',
        filename: NEW_TSX,
        errors: [{ messageId: 'literalEase' }]
      },
      {
        code: "const a = { ease: [0.4, 0, 0.2, 1] as const, transition: { ease: 'cubic-bezier(0.4, 0, 0.2, 1)' } }",
        filename: NEW_TSX,
        errors: [{ messageId: 'literalEase' }, { messageId: 'literalEase' }]
      },
      // Tailwind 数字类与任意值类：字符串、模板字符串、cn() 实参、带变体前缀。
      {
        code: 'const x = <div className="transition-opacity duration-200" />',
        filename: NEW_TSX,
        errors: [{ messageId: 'literalClass', data: { cls: 'duration-200' } }]
      },
      {
        code: 'const x = <div className="duration-[220ms] delay-150" />',
        filename: NEW_TSX,
        errors: [{ messageId: 'literalClass' }]
      },
      {
        code: "const c = cn('delay-[40ms]', open && 'md:duration-500')",
        filename: NEW_TSX,
        errors: [{ messageId: 'literalClass' }, { messageId: 'literalClass' }]
      },
      {
        code: 'const x = <div className={`ease-[cubic-bezier(0.4,0,0.2,1)] ${on ? "a" : "b"}`} />',
        filename: NEW_TSX,
        errors: [{ messageId: 'literalClass', data: { cls: 'ease-[' } }]
      },
      // 样式属性字符串里带时间值。
      {
        code: "const a = { transition: 'opacity 200ms ease', transitionDuration: '0.2s' }",
        filename: NEW_TSX,
        errors: [
          { messageId: 'literalStyleTime', data: { key: 'transition' } },
          { messageId: 'literalStyleTime', data: { key: 'transitionDuration' } }
        ]
      },
      {
        code: "const a = { transitionDelay: '40ms', animation: 'pulse 2s infinite', animationDuration: '.5s', animationDelay: `120ms` }",
        filename: NEW_TSX,
        errors: [
          { messageId: 'literalStyleTime' },
          { messageId: 'literalStyleTime' },
          { messageId: 'literalStyleTime' },
          { messageId: 'literalStyleTime' }
        ]
      },
      // 存量基线：登记的文件里，一处命中放行，超出的照报。
      {
        code: "const a = 'duration-500'; const b = 'duration-500'",
        filename: 'src/shared/components/matters/MatterCreateDialog.tsx',
        errors: [{ messageId: 'literalClass', column: 37 }]
      }
    ]
  }
]

for (const c of cases) {
  describe(`${c.rule}${c.tester === tsxTester ? ' (ts)' : ''}`, () => {
    test('valid + invalid fixtures', () => {
      const def = plugin.rules[c.rule]
      if (!def) throw new Error(`rule not registered: ${c.rule}`)
      c.tester.run(c.rule, def, { valid: c.valid, invalid: c.invalid })
    })
  })
}

// lib/baseline.cjs：用一条探针规则（每个 `bad` 标识符算一处命中）配临时基线文件验证计数语义。
describe('lib/baseline.cjs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'eslint-baseline-'))
  const baselinePath = join(dir, 'probe-baseline.json')
  writeFileSync(baselinePath, JSON.stringify({ 'src/legacy.ts': 2 }))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const probe: Rule.RuleModule = {
    meta: {
      type: 'problem',
      messages: { hit: 'bad identifier', ...baselineLib.BASELINE_MESSAGES },
      schema: []
    },
    create(context) {
      const baseline = baselineLib.createBaseline(context, baselinePath)
      return {
        'Program:exit': baseline.exit,
        Identifier(node) {
          if (node.name === 'bad') baseline.hit({ node, messageId: 'hit' })
        }
      }
    }
  }

  test('恰好等于基线不报；超出的每一处报错；低于基线报 baselineStale', () => {
    baseTester.run('baseline-probe', probe, {
      valid: [
        { code: 'bad; bad', filename: 'src/legacy.ts' },
        { code: 'good', filename: 'src/fresh.ts' }
      ],
      invalid: [
        {
          code: 'bad; bad; bad; bad',
          filename: 'src/legacy.ts',
          errors: [
            { messageId: 'hit', column: 11 },
            { messageId: 'hit', column: 16 }
          ]
        },
        {
          code: 'bad',
          filename: 'src/legacy.ts',
          errors: [{ messageId: 'baselineStale', line: 1, column: 1 }]
        },
        {
          code: 'good',
          filename: 'src/legacy.ts',
          errors: [{ messageId: 'baselineStale' }]
        },
        {
          code: 'bad',
          filename: 'src/fresh.ts',
          errors: [{ messageId: 'hit' }]
        }
      ]
    })
  })

  test('单行豁免的那一处不占名额，存量不会被挤出基线', () => {
    const disable = '// eslint-disable-next-line rule-to-test/baseline-disabled -- why'
    baseTester.run('baseline-disabled', probe, {
      valid: [
        { code: `${disable}\nbad\nbad\nbad`, filename: 'src/legacy.ts' },
        {
          code: 'bad // eslint-disable-line rule-to-test/baseline-disabled -- why\nbad\nbad',
          filename: 'src/legacy.ts'
        }
      ],
      invalid: [
        {
          code: `${disable}\nbad\nbad\nbad\nbad`,
          filename: 'src/legacy.ts',
          errors: [{ messageId: 'hit', line: 5 }]
        },
        {
          // 豁免的是别的规则。
          code: '// eslint-disable-next-line no-undef\nbad\nbad\nbad',
          filename: 'src/legacy.ts',
          errors: [{ messageId: 'hit', line: 4 }]
        }
      ]
    })
  })
})

// 每条带基线的规则都要在 Program:exit 报 baselineStale，否则修掉违例后基线不会被逼着收紧。
// 取基线里真实登记的一个文件名、喂一段没有任何命中的代码：这条规则认领的每份基线都该各报一条。
describe('带基线的规则都接了 baselineStale', () => {
  const readBaseline = (file: string): Record<string, number> =>
    JSON.parse(readFileSync(join(FRONTEND_ROOT, 'eslint-rules', file), 'utf8')) as Record<
      string,
      number
    >

  for (const [name, def] of Object.entries(plugin.rules)) {
    const files = def.baselineFiles
      ? Object.keys(def.baselineFiles)
      : def.baselineFile
        ? [def.baselineFile]
        : []
    const baselines = files.map(readBaseline)
    const probe = baselines.flatMap((baseline) => Object.keys(baseline))[0]
    // 基线已经清空的规则没有可借用的文件名，计数语义由上面的 lib/baseline.cjs 用例保证。
    if (probe === undefined) continue

    test(name, () => {
      const stale = baselines.filter((baseline) => probe in baseline).length
      baseTester.run(name, def, {
        valid: [],
        invalid: [
          {
            code: 'const untouched = 1',
            filename: probe,
            errors: Array.from({ length: stale }, () => ({ messageId: 'baselineStale' }))
          }
        ]
      })
    })
  }
})

// no-literal-motion-timing 只在事项、「今天」、决策、助手活动四个目录启用，按真实配置跑一遍。
describe('no-literal-motion-timing 的启用范围', () => {
  const eslint = new ESLint({
    cwd: FRONTEND_ROOT,
    cache: false,
    ruleFilter: ({ ruleId }) => ruleId === 'mailagent/no-literal-motion-timing'
  })
  const code = 'export const a = { duration: 0.3 }\n'

  async function count(file: string): Promise<number> {
    const [result] = await eslint.lintText(code, { filePath: join(FRONTEND_ROOT, file) })
    return result.messages.filter((m) => m.ruleId === 'mailagent/no-literal-motion-timing').length
  }

  test('四个目录里报错', async () => {
    for (const file of [
      'src/shared/components/matters/X.tsx',
      'src/shared/components/matters/detail/X.ts',
      'src/shared/components/today/X.tsx',
      'src/shared/decisions/X.tsx',
      'src/shared/agent-activity/X.ts'
    ]) {
      expect(await count(file), file).toBe(1)
    }
  })

  test('其他目录不报', async () => {
    for (const file of [
      'src/shared/components/agents/X.tsx',
      'src/shared/components/ui/X.tsx',
      'src/shared/lib/X.ts',
      'src/shared/decisionsX/X.ts'
    ]) {
      expect(await count(file), file).toBe(0)
    }
  })
})

// no-restricted-imports 的限定名单写在 eslint.config.mjs 里，这里按真实配置跑一遍。
describe('no-restricted-imports 的限定导入', () => {
  const eslint = new ESLint({
    cwd: FRONTEND_ROOT,
    cache: false,
    ruleFilter: ({ ruleId }) => ruleId === 'no-restricted-imports'
  })

  async function restricted(code: string, file: string): Promise<number> {
    const [result] = await eslint.lintText(code, { filePath: join(FRONTEND_ROOT, file) })
    return result.messages.filter((m) => m.ruleId === 'no-restricted-imports').length
  }

  const useShortcut = "import { useShortcut } from '@shared/hooks/useShortcut'\nuseShortcut()\n"
  const gatewayText = "import { gatewayErrorText } from './groupPresentation'\ngatewayErrorText()\n"
  const tabScroll =
    "import { getObjectTabScroll, saveObjectTabScroll } from '@shared/state/tab-workspace-bridge'\ngetObjectTabScroll()\nsaveObjectTabScroll()\n"

  test('组件不直接用快捷键总线，只有 useKeymapShortcut 可以', async () => {
    expect(await restricted(useShortcut, 'src/shared/components/x/Panel.tsx')).toBe(1)
    expect(
      await restricted(
        "import { useShortcut } from './useShortcut'\nuseShortcut()\n",
        'src/shared/hooks/useOther.ts'
      )
    ).toBe(1)
    expect(await restricted(useShortcut, 'src/shared/hooks/useKeymapShortcut.ts')).toBe(0)
    expect(
      await restricted(
        "import { isEditableTarget, isInsideOverlay } from '@shared/hooks/useShortcut'\nisEditableTarget()\nisInsideOverlay()\n",
        'src/shared/components/x/Panel.tsx'
      )
    ).toBe(0)
  })

  test('gatewayErrorText 只给 GroupChatView 用', async () => {
    expect(await restricted(gatewayText, 'src/shared/components/agents/groups/Other.tsx')).toBe(1)
    expect(
      await restricted(
        "import { gatewayErrorText } from '@shared/components/agents/groups/groupPresentation'\ngatewayErrorText()\n",
        'src/shared/components/x/Panel.tsx'
      )
    ).toBe(1)
    expect(
      await restricted(gatewayText, 'src/shared/components/agents/groups/GroupChatView.tsx')
    ).toBe(0)
    expect(
      await restricted(
        "import { groupTitle } from './groupPresentation'\ngroupTitle()\n",
        'src/shared/components/agents/groups/Other.tsx'
      )
    ).toBe(0)
  })

  test('对象标签的滚动位置只经 useViewMemory 存取', async () => {
    expect(await restricted(tabScroll, 'src/shared/components/x/Panel.tsx')).toBe(2)
    expect(await restricted(tabScroll, 'src/shared/hooks/useViewMemory.ts')).toBe(0)
    expect(
      await restricted(
        "import { openObjectTab } from '@shared/state/tab-workspace-bridge'\nopenObjectTab()\n",
        'src/shared/components/x/Panel.tsx'
      )
    ).toBe(0)
  })

  test('按文件放行一条限制时，其余限制仍然生效', async () => {
    const gsap = "import gsap from 'gsap'\ngsap.to()\n"
    expect(await restricted(gsap, 'src/shared/hooks/useKeymapShortcut.ts')).toBe(1)
    expect(await restricted(gsap, 'src/shared/hooks/useViewMemory.ts')).toBe(1)
    expect(
      await restricted(gsap, 'src/shared/components/agents/groups/GroupChatView.tsx')
    ).toBe(1)
    expect(await restricted(gsap, 'src/shared/lib/gsap.ts')).toBe(0)
    expect(await restricted(useShortcut, 'src/shared/lib/gsap.ts')).toBe(1)
  })
})
