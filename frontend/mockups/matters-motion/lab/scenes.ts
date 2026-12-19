// 场景注册：自动发现 scenes/<id>/index.tsx。新增场景只需新建目录，不改任何共享文件。
//
// 每个场景的 index.tsx 导出：
//   export const meta: SceneMeta = { id: 'deck', title: '决策牌堆', order: 20, summary: '…' }
//   export default function DeckScene() { … }

import type { ComponentType } from 'react'

import type { CoreTokenName } from './tokens'

export interface SceneMeta {
  /** 路由名，即地址栏 #id。只能用小写字母、数字、连字符；必须等于目录名 */
  id: string
  /** 导航里的标题 */
  title: string
  /** 排序：today 10 · deck 20 · run 30 · mark 40 · ambient 50 · rhythm 60 · reduced 70 · tokens 80 */
  order: number
  /** 一句话说明，显示在导航和舞台标题下 */
  summary: string
  /** 本场景用到的核心令牌；调参面板把这些组排在最前 */
  tokens?: readonly CoreTokenName[]
  /**
   * 舞台怎样摆放内容：
   * - width：内容框宽度（px），按产品真实尺寸，例如「今天」页一栏 720；'fluid' = 撑满舞台
   * - align：内容框在舞台里垂直居中还是贴顶，缺省 'top'
   * - surface：舞台底色。'app' = 产品窗口底（ink-0，缺省）；'plain' = 不画底，场景自己画
   */
  stage?: {
    width?: number | 'fluid'
    align?: 'top' | 'center'
    surface?: 'app' | 'plain'
  }
}

export interface SceneEntry {
  meta: SceneMeta
  Component: ComponentType
}

interface SceneModule {
  meta?: SceneMeta
  default?: ComponentType
}

// 托管环境保留的锚点名，不能用作场景 id。
const RESERVED = new Set(['settings', 'sidebar', 'customize', 'upgrade', 'downloads'])

function validId(id: string): boolean {
  return /^[a-z0-9-]+$/.test(id) && !RESERVED.has(id) && !id.startsWith('comment-')
}

const modules = import.meta.glob<SceneModule>('../scenes/*/index.tsx', { eager: true })

export const SCENES: readonly SceneEntry[] = Object.entries(modules)
  .flatMap(([path, mod]): SceneEntry[] => {
    const dir = /\/scenes\/([^/]+)\/index\.tsx$/.exec(path)?.[1]
    const meta = mod.meta
    const Component = mod.default
    if (!meta || !Component || !dir) {
      console.warn(`[lab] 跳过 ${path}：需要导出 meta 与默认组件`)
      return []
    }
    if (meta.id !== dir || !validId(meta.id)) {
      console.warn(`[lab] 跳过 ${path}：meta.id 必须等于目录名，且只用小写字母、数字、连字符`)
      return []
    }
    return [{ meta, Component }]
  })
  .sort((a, b) => a.meta.order - b.meta.order || a.meta.id.localeCompare(b.meta.id))

export function findScene(id: string | null | undefined): SceneEntry | undefined {
  return id ? SCENES.find((s) => s.meta.id === id) : undefined
}

/** 默认场景：有 today 打开 today，否则排序最前的。 */
export function defaultScene(): SceneEntry | undefined {
  return findScene('today') ?? SCENES[0]
}
