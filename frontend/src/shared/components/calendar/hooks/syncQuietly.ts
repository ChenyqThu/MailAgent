// 编辑和改期只写 Exchange，本地那一行要等同步。静默同步一次，结果几秒内出现在日历和今日页上，
// 不用等下一轮轮询（约 60 秒）。失败只记 console：写入本身已经成功。

import type { QueryClient } from '@tanstack/react-query'

import type { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'

export async function syncQuietly(
  mailApi: ReturnType<typeof useMailApi>,
  qc: QueryClient,
  calendarName: string | undefined
): Promise<void> {
  try {
    await mailApi.calendar.syncTrigger({ full: true, calendarName })
    void qc.invalidateQueries({ queryKey: qk.calendar.events() })
    void qc.invalidateQueries({ queryKey: qk.calendar.agenda() })
    void qc.invalidateQueries({ queryKey: qk.calendar.event() })
    // 今日页页首的「下一个硬时间点」可能就是刚改的这一场。
    void qc.invalidateQueries({ queryKey: qk.today.all() })
  } catch (err) {
    console.error('[calendar] sync after save', err)
  }
}
