// ModelPicker 的辅助：当前模型补行、按厂商分格、列表高度、滑块刻度的位置、关闭后把焦点还给谁。

import { getNearestEditorFromDOMNode } from 'lexical'

import { refProviderId, stripProviderPrefix } from '@shared/hooks/useLlmProviders'
import {
  composeComposerModelOption,
  groupComposerModels,
  type ComposerModelGroup,
  type ComposerModelOption
} from '@shared/hooks/useComposerModels'

/** 当前选中值不在启用列表里（Settings 里被取消勾选、或换了 provider）时，仍把它作为一行
 *  显示出来并标「（未启用）」—— 否则菜单里一个 checked 项都没有，用户看不出自己在用什么。
 *  同 provider 的兄弟行能提供 label/protocol 就借来（图标与目录查表因此仍然对）。 */
export function withCurrentModel(
  options: ComposerModelOption[],
  current: string | null
): { options: ComposerModelOption[]; orphanRef: string | null } {
  if (current === null || current === '') return { options, orphanRef: null }
  if (options.some((o) => o.ref === current)) return { options, orphanRef: null }
  const providerId = refProviderId(current)
  const sibling = options.find((o) => o.providerId === providerId)
  // 走同一个合成器 → 孤儿行也吃得到目录元数据（否则「被取消勾选的当前模型」会莫名比别的行少
  // 一半信息，看起来像 bug）。
  const orphan = composeComposerModelOption({
    ref: current,
    providerId,
    providerLabel: sibling?.providerLabel ?? null,
    protocol: sibling?.protocol ?? null,
    modelId: stripProviderPrefix(current),
    rowDisplayName: null,
    rowCapabilities: null,
    rowMaxOutput: null,
    rowContextWindow: null
  })
  return { options: [...options, orphan], orphanRef: current }
}

/** 组标题的厂商 logo 来源。组标题渲染的是 **provider 本身**（一家中转可以什么模型都挂），
 *  所以只在这家服务商的**每一个**模型都指向同一家目录厂商时才采纳它 —— 一致是**事实**，不是猜。
 *  混装组没有共识 → null → 落回 providerId/protocol。 */
export function groupCatalogProviderId(group: ComposerModelGroup): string | null {
  const first = group.options[0]?.catalogMeta?.catalogProviderId ?? null
  if (!first) return null
  return group.options.every((o) => o.catalogMeta?.catalogProviderId === first) ? first : null
}

/** 图标栏的一格：一家模型厂商，里面按服务商分组。 */
export interface ModelVendor {
  key: string
  /** 目录里的厂商名；目录查不到时为 null，由界面写服务商名。 */
  name: string | null
  groups: ComposerModelGroup[]
}

/** 目录里查不到厂商的模型，按它所在的服务商归一格。 */
export function modelVendorKey(option: ComposerModelOption): string {
  return option.catalogMeta?.catalogProviderId ?? option.providerId
}

export function groupModelsByVendor(options: ComposerModelOption[]): ModelVendor[] {
  const byVendor = new Map<string, ComposerModelOption[]>()
  for (const option of groupComposerModels(options).flatMap((g) => g.options)) {
    const key = modelVendorKey(option)
    byVendor.set(key, [...(byVendor.get(key) ?? []), option])
  }
  return [...byVendor].map(([key, members]) => ({
    key,
    name: members.find((o) => o.catalogMeta)?.catalogMeta?.catalogProviderName ?? null,
    groups: groupComposerModels(members)
  }))
}

const ROW_H = 36
const HEADING_H = 28
const RAIL_STEP = 32
const MAX_ROWS = 6
const LIST_PADDING = 8

/** 列表区的高度：按最长的那家算，最多 6 行；图标栏的格子也要放得下。切厂商时弹层不跳。 */
export function modelListHeight(vendors: ModelVendor[], headings: boolean): number {
  const lists = vendors.map((v) =>
    v.groups.reduce((h, g) => h + g.options.length * ROW_H + (headings ? HEADING_H : 0), 0)
  )
  const rail = vendors.length > 1 ? vendors.length * RAIL_STEP : 0
  return Math.min(MAX_ROWS * ROW_H, Math.max(rail, ...lists)) + LIST_PADDING
}

/** 和 `within` 同一个 form 的输入框。Lexical 的要用它自己的 focus()：浏览器原生的会把光标放到开头。 */
export function composerInput(within: HTMLElement | null): Pick<HTMLElement, 'focus'> | null {
  const input = within
    ?.closest('form')
    ?.querySelector<HTMLElement>('[contenteditable="true"], textarea')
  if (!input) return null
  const editor = getNearestEditorFromDOMNode(input)
  return editor === null ? input : { focus: () => editor.focus() }
}

/** 第 index 档在滑轨上的位置：滑块的圆点（16px）不出滑轨两端，刻度要跟着它的圆心。 */
export function sliderStopLeft(index: number, count: number): string {
  const ratio = count <= 1 ? 0 : index / (count - 1)
  return `calc(8px + ${ratio} * (100% - 16px))`
}
