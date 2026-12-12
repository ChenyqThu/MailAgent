import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'

/** 统计卡和看板小标题的标签样式：英文保持等宽小号大写，中文换成正文字体（11px 等宽字放中文发虚）。
 *  运维页、模型看板共用。 */
export function useStatLabelClass(): string {
  return useCjkMonoSwap('text-micro font-mono uppercase')
}
