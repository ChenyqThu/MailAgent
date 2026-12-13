// Sprint 1.7 fixtures — each non-negotiable lint rule gets one valid + one
// invalid example. ESLint's RuleTester throws on missing reports / spurious
// reports, so the assertions are implicit: if `ruleTester.run` completes,
// the rule's selector + report() match the expected outputs.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RuleTester, type Rule } from 'eslint'
import { afterAll, describe, test } from 'vitest'

const require = createRequire(import.meta.url)
const plugin = require('../eslint-rules/index.cjs') as {
  rules: Record<string, Rule.RuleModule>
}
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
    rule: 'no-large-radius',
    tester: baseTester,
    valid: [
      { code: "const c = 'rounded-lg rounded-full'" },
      { code: "const c = 'rounded-[16px]'" }
    ],
    invalid: [
      { code: "const c = 'rounded-3xl'", errors: [{ messageId: 'named' }] },
      { code: "const c = 'rounded-[24px]'", errors: [{ messageId: 'arbitrary' }] }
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
      { code: 'const x = <span className="text-micro">{t(\'nav.section.aiAgents\')}</span>', filename: 'src/shared/components/NewComp.tsx' }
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
  }
]

for (const c of cases) {
  describe(c.rule, () => {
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
})
