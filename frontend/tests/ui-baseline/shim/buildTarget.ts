// 页面数据走网页版的 HttpApi，界面能力按 macOS 桌面版显示：
// 这里顶替 src/shared/lib/buildTarget.ts，让 isWebBuild() 返回 false。
export function resolveBuildTarget(): string | undefined {
  return 'web'
}

export function isWebBuild(): boolean {
  return false
}
