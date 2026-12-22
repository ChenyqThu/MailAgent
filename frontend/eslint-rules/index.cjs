// Local ESLint v9 plugin holding the design-system non-negotiables
// (DESIGN.md §14 + §16.6 + §17 — see REVIEW-LOG H-08). Each rule has a
// fixture-test in `eslint-rules/tests/rules.test.cjs` driven by
// ESLint's RuleTester so the rules themselves cannot regress silently.

module.exports = {
  meta: { name: 'mailagent-local-rules', version: '0.1.0' },
  rules: {
    'no-raw-hex': require('./rules/no-raw-hex.cjs'),
    'no-banned-colors': require('./rules/no-banned-colors.cjs'),
    'radius-from-scale': require('./rules/radius-from-scale.cjs'),
    'no-gradient-bg': require('./rules/no-gradient-bg.cjs'),
    'no-heavy-shadow': require('./rules/no-heavy-shadow.cjs'),
    'no-grayscale-surface': require('./rules/no-grayscale-surface.cjs'),
    'no-coral-flood': require('./rules/no-coral-flood.cjs'),
    'no-cjk-in-mono-size': require('./rules/no-cjk-in-mono-size.cjs'),
    'no-cjk-dynamic-t-in-mono-size': require('./rules/no-cjk-dynamic-t-in-mono-size.cjs'),
    'no-prefers-color-scheme': require('./rules/no-prefers-color-scheme.cjs'),
    'no-transition-all': require('./rules/no-transition-all.cjs'),
    'no-mailbox-literals': require('./rules/no-mailbox-literals.cjs'),
    'no-banned-gsap-ease': require('./rules/no-banned-gsap-ease.cjs'),
    'no-hardcoded-locale-format': require('./rules/no-hardcoded-locale-format.cjs'),
    // 交互与文案约定：一律 error。棘轮类的存量走按文件计数基线（lib/baseline.cjs，基线只降不升），
    // 零容忍类不设基线。
    'no-raw-error-text': require('./rules/no-raw-error-text.cjs'),
    'failure-toast-exit': require('./rules/failure-toast-exit.cjs'),
    'mutation-trigger-needs-pending': require('./rules/mutation-trigger-needs-pending.cjs'),
    'no-cjk-literal-in-jsx': require('./rules/no-cjk-literal-in-jsx.cjs'),
    'no-raw-enum-on-screen': require('./rules/no-raw-enum-on-screen.cjs'),
    'refetch-says-reload': require('./rules/refetch-says-reload.cjs'),
    'no-raw-shortcut-key': require('./rules/no-raw-shortcut-key.cjs'),
    'no-literal-shortcut-text': require('./rules/no-literal-shortcut-text.cjs'),
    'no-build-target-probe': require('./rules/no-build-target-probe.cjs'),
    'no-title-on-interactive': require('./rules/no-title-on-interactive.cjs'),
    'icon-button-needs-tip': require('./rules/icon-button-needs-tip.cjs'),
    'no-adhoc-scrim': require('./rules/no-adhoc-scrim.cjs'),
    'no-literal-motion-timing': require('./rules/no-literal-motion-timing.cjs'),
    // 统一组件：页面不手写控件，不绕过 components/ui 和 components/icons 直接用底层库。
    'no-raw-control': require('./rules/no-raw-control.cjs'),
    'no-direct-ui-library': require('./rules/no-direct-ui-library.cjs')
  }
}
