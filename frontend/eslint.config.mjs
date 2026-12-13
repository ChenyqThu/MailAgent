import { createRequire } from 'node:module'

import { defineConfig } from 'eslint/config'
import tseslint from '@electron-toolkit/eslint-config-ts'
import eslintConfigPrettier from '@electron-toolkit/eslint-config-prettier'
import eslintPluginReact from 'eslint-plugin-react'
import eslintPluginReactHooks from 'eslint-plugin-react-hooks'
import eslintPluginReactRefresh from 'eslint-plugin-react-refresh'

// CommonJS interop — the local plugin stays .cjs so ESLint's runtime (also
// CJS) can require it without ESM transformer surprises.
const require = createRequire(import.meta.url)
const localRules = require('./eslint-rules/index.cjs')

export default defineConfig(
  {
    ignores: [
      '**/node_modules',
      '**/dist',
      '**/out',
      '**/*.gen.ts',
      // 🔴 08-02 review F9 — 本地遗留的构建产物（`frontend/index.js` / `index-<hash>.js`，实测
      // 6.9MB minified bundle）。.gitignore 已排它们，但 eslint flat config **不读 .gitignore**，
      // 于是本地每次 `pnpm lint` 都去解析这坨 —— 它一个人就贡献 2121 个 error，也是
      // `pnpm lint` 4GB/8GB 两次 OOM 的主因。CI 上没有这些文件（未跟踪），所以这条只影响本地，
      // 但没有它「本地跑不完 lint」会一直是「没人看得见 lint」的根因。
      'index.js',
      'index-*.js',
      'archive/**',
      'mockup-*.html',
      // 08-18 —— `mockups/<name>/` 是给 owner 验收交互与版式的原型页（独立 vite
      // 入口，不进任何构建产物，也不被 src 引用）。它们**有意**不守渲染层的规矩：
      // 内联常量、重复代码、非 token 字号都无所谓，价值在「能跑起来给人点」。
      // 不排掉的话 CI 的 `eslint --quiet .` 会因为原型代码红掉。
      'mockups/**',
      // ESLint plugin source uses CommonJS by design (loaded by ESLint runtime,
      // not bundled), and codegen scripts run under tsx — neither should be
      // linted as renderer/main TS.
      'eslint-rules/**',
      'scripts/**',
      // poc/ 是一次性视觉验证脚手架（cards 卡片形态 + 截图存档），产品代码零引用、不参与打包 ——
      // 与 scripts/** 同类。08-02 建 CI lint 闸时它是 `eslint .` 下仅剩的 2 个 error 来源。
      'poc/**',
      // RuleTester fixtures intentionally contain banned tailwind classes /
      // raw hex / `@media (prefers-color-scheme)` as *invalid* examples;
      // linting the test file would re-flag them.
      'tests/**',
      // docs/ 下是一次性审计 / workflow 脚本（如 impeccable-review/*.mjs），与
      // scripts/** 同类——非产品 renderer/main 代码，不参与产品 lint。
      'docs/**'
    ]
  },
  tseslint.configs.recommended,
  eslintPluginReact.configs.flat.recommended,
  eslintPluginReact.configs.flat['jsx-runtime'],
  {
    settings: {
      react: {
        version: 'detect'
      }
    }
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': eslintPluginReactHooks,
      'react-refresh': eslintPluginReactRefresh,
      mailagent: localRules
    },
    rules: {
      ...eslintPluginReactHooks.configs.recommended.rules,
      ...eslintPluginReactRefresh.configs.vite.rules,
      // `_` 前缀 = 有意未使用（接口契约要求的位置参数 / 解构出但本实现不取的字段，
      // 如 chat 工具 handler 的 _ctx、http_platform 的 _senderAddr）。tseslint.recommended
      // 默认不豁免 `_`，这里显式开 ignorePattern 对齐业界约定（避免为消 lint 去删签名参数）。
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_'
        }
      ],
      // 🔴 react-refresh 的 9 处存量已在本批全部拆干净（_cardShell → +_cardShell.lib.ts，
      // custom-agent/shared.tsx → shared.ts + DangerBlock.tsx，另三处各拆一个 helper 文件），
      // 故**不降级**、保持 vite 预设的 error。这里显式重申一遍带 options 的形态，是因为写成裸
      // 的 'error'/'warn' 会**丢掉 allowConstantExport**（vite 预设是 ['error', {…}]），
      // 常量导出会开始误报 —— 本批降级时就当场踩过这个坑。
      'react-refresh/only-export-components': ['error', { allowConstantExport: true }],
      // REVIEW-LOG H-08 / DESIGN.md §14 + §16.6 + §17 non-negotiables.
      'mailagent/no-raw-hex': 'error',
      'mailagent/no-banned-colors': 'error',
      'mailagent/no-large-radius': 'error',
      'mailagent/no-gradient-bg': 'error',
      'mailagent/no-heavy-shadow': 'error',
      'mailagent/no-grayscale-surface': 'error',
      'mailagent/no-coral-flood': 'error',
      'mailagent/no-cjk-in-mono-size': 'error',
      'mailagent/no-cjk-dynamic-t-in-mono-size': 'error',
      'mailagent/no-prefers-color-scheme': 'error',
      'mailagent/no-transition-all': 'error',
      'mailagent/no-mailbox-literals': 'error',
      'mailagent/no-banned-gsap-ease': 'error',
      'mailagent/no-hardcoded-locale-format': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'gsap',
              message: 'Import gsap/useGSAP/Flip/DUR from @shared/lib/gsap instead of direct gsap.'
            }
          ],
          patterns: [
            {
              regex: '^gsap/',
              message: 'Import gsap/useGSAP/Flip/DUR from @shared/lib/gsap instead of direct gsap/*.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['src/shared/lib/gsap.ts'],
    rules: {
      'no-restricted-imports': 'off'
    }
  },
  eslintConfigPrettier,
  {
    // 关闭 prettier/prettier 规则（格式仍由 `pnpm format` 负责），避免上千条格式化噪音
    // 掩盖真实静态缺陷（react-hooks/* 告警）。eslint-config-prettier 的冲突禁用仍保留。
    rules: {
      'prettier/prettier': 'off'
    }
  }
)
