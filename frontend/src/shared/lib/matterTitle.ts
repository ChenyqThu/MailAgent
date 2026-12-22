import type { TFunction } from 'i18next'

/** 事项在界面上的名字。收集箱的 `title` 是库里的固定值，按 `builtin` 显示本地化的名字。 */
export function matterTitle(
  title: string,
  builtin: string | null | undefined,
  t: TFunction
): string {
  return builtin === 'inbox' ? t('matters.builtin.inbox') : title
}
