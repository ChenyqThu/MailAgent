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

// no-restricted-imports 的各条限制。flat config 里后面的同名规则是整体覆盖、不合并，
// 所以个别文件要放行其中一条时，用 restrictedImports('<键>') 重新生成去掉那一条的整条规则。
const IMPORT_RESTRICTIONS = {
  gsap: {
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
  },
  // gatewayErrorText 只给真正打网关的调用（群聊发消息、停止）用。
  gatewayErrorText: {
    patterns: [
      {
        regex: '(^|/)groupPresentation$',
        importNames: ['gatewayErrorText'],
        message:
          'gatewayErrorText is for gateway calls in GroupChatView only — other failures go through toastFailure / describeError.'
      }
    ]
  },
  // 按键只走 keymap，组件不直接用总线。isEditableTarget 等工具函数照常可以引入。
  useShortcut: {
    patterns: [
      {
        regex: '(^|/)useShortcut$',
        importNames: ['useShortcut'],
        message:
          'Register keys by keymap id: useKeymapShortcut / useKeymapAction / matchesKeymap from @shared/hooks/useKeymapShortcut.'
      }
    ]
  },
  // 滚动位置和焦点的保存与恢复只走 useViewMemory（第一次打开的对象从顶部开始）。
  objectTabScroll: {
    patterns: [
      {
        regex: '(^|/)tab-workspace-bridge$',
        importNames: ['getObjectTabScroll', 'saveObjectTabScroll'],
        message: 'Use useViewMemory(routeKey, objectKey) from @shared/hooks/useViewMemory.'
      }
    ]
  }
}

function restrictedImports(...except) {
  const kept = Object.entries(IMPORT_RESTRICTIONS)
    .filter(([key]) => !except.includes(key))
    .map(([, restriction]) => restriction)
  return [
    'error',
    {
      paths: kept.flatMap((restriction) => restriction.paths ?? []),
      patterns: kept.flatMap((restriction) => restriction.patterns ?? [])
    }
  ]
}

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
      'mailagent/radius-from-scale': 'error',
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
      // 交互与文案约定。一律 error；棘轮类的存量在 eslint-rules/*-baseline.json 里按文件计数放行，
      // 只降不升（修掉一处就把对应基线减 1，`node eslint-rules/sync-baselines.cjs` 可以整体重算）。
      // 零容忍类（failure-toast-exit、mutation-trigger-needs-pending、no-cjk-literal-in-jsx、
      // refetch-says-reload、no-adhoc-scrim、no-title-on-interactive 的 shortcutInTitle）不设基线。
      'mailagent/no-raw-error-text': 'error',
      'mailagent/failure-toast-exit': 'error',
      'mailagent/mutation-trigger-needs-pending': 'error',
      'mailagent/no-cjk-literal-in-jsx': 'error',
      'mailagent/no-raw-enum-on-screen': 'error',
      'mailagent/refetch-says-reload': 'error',
      'mailagent/no-raw-shortcut-key': 'error',
      'mailagent/no-literal-shortcut-text': 'error',
      'mailagent/no-build-target-probe': 'error',
      'mailagent/no-title-on-interactive': 'error',
      'mailagent/icon-button-needs-tip': 'error',
      'mailagent/no-adhoc-scrim': 'error',
      'mailagent/no-raw-control': 'error',
      'mailagent/no-direct-ui-library': 'error',
      'no-restricted-imports': restrictedImports()
    }
  },
  {
    files: ['src/shared/lib/gsap.ts'],
    rules: { 'no-restricted-imports': restrictedImports('gsap') }
  },
  {
    files: ['src/shared/components/agents/groups/GroupChatView.tsx'],
    rules: { 'no-restricted-imports': restrictedImports('gatewayErrorText') }
  },
  {
    files: ['src/shared/hooks/useKeymapShortcut.ts'],
    rules: { 'no-restricted-imports': restrictedImports('useShortcut') }
  },
  {
    files: ['src/shared/hooks/useViewMemory.ts'],
    rules: { 'no-restricted-imports': restrictedImports('objectTabScroll') }
  },
  {
    // 动效时长、弹簧和曲线只从 @shared/lib/motion-tokens 取：事项、「今天」、决策、助手活动四个目录先行。
    // 存量（目前只有 MatterCreateDialog 的一处 duration-500）登记在 eslint-rules/no-literal-motion-timing-baseline.json，只降不升。
    files: [
      'src/shared/components/matters/**/*.{ts,tsx}',
      'src/shared/components/today/**/*.{ts,tsx}',
      'src/shared/decisions/**/*.{ts,tsx}',
      'src/shared/agent-activity/**/*.{ts,tsx}'
    ],
    rules: { 'mailagent/no-literal-motion-timing': 'error' }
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
