// 成员设置表单里多行输入框和模型下拉的样式。
// 独立 .ts 叶子：component 文件导出非组件值会破 react-refresh 的 Fast Refresh 边界。
export const TEXTAREA_CLASS =
  'scrollbar-thin block w-full resize-y rounded-[var(--r-ctl)] border border-ink-border input-surface px-3 py-2 text-aux leading-relaxed text-ink-fg placeholder:text-ink-fg-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:cursor-not-allowed disabled:opacity-50'

/** 和设置页的 SettingSelect 同宽。模型下拉按服务商分组，用不了 SettingSelect。 */
export const MODEL_SELECT_CLASS = 'w-auto min-w-[120px] max-w-[340px]'

/** 控件下面的补充说明。 */
export const NOTE_CLASS = 'mt-1.5 text-aux text-ink-fg-2'
