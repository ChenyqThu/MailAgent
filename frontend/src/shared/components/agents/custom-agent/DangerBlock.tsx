// 从 shared.tsx 拆出（08-02 review F9）：react-refresh/only-export-components 要求一个文件
// 只导出组件；shared 那边现在是纯逻辑（.ts），本文件是它唯一的组件成员。

/** 红样式警示块（创建规则 / grant_exec 共用形态）。 */
export function DangerBlock({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div className="break-words rounded-[var(--r-ctl)] bg-fail/10 px-3 py-2.5 text-aux text-fail">
      {children}
    </div>
  )
}
