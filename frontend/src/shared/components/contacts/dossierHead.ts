// 档案头的外壳几何：真实档案头与加载骨架共用，加载完成时才不会跳一下。

export const DOSSIER_HEAD_CLASS = 'shrink-0 border-b border-ink-border px-[22px] pb-3.5 pt-4'
export const DOSSIER_AVATAR_SIZE = 48
/** 档案头统计行（往来数 + 起止时间）。行高按 text-aux（20px）定，英文下数字用 text-meta 也不会变矮。 */
export const DOSSIER_STATS_CLASS = 'mt-2 flex min-h-[20px] flex-wrap items-center gap-3 text-aux'
