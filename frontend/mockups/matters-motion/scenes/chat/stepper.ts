// 一段脚本的步骤状态：单步、跳转、自动走一遍。两栏读同一个 step，所以始终同步。
// 等待时长走 useLabSequence，跟播放速度。

import { useCallback, useMemo, useState } from 'react'

import { useLabSequence } from '../../lab'

export interface Stepper {
  /** 当前步骤（从 0 数） */
  step: number
  playing: boolean
  /** 重置或重新开始一遍时加一，用作真实组件的 key，让它们从头挂载 */
  epoch: number
  next(): void
  goto(i: number): void
  reset(): void
  play(): void
}

/**
 * @param dwell 每一步停留的毫秒数（1× 速度）：dwell[i] 是进入第 i 步之后等多久进入下一步，
 *              数组长度就是步数，最后一项不用。
 */
export function useStepper(dwell: readonly number[]): Stepper {
  const seq = useLabSequence()
  const last = dwell.length - 1
  const [step, setStep] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [epoch, setEpoch] = useState(0)

  const next = useCallback((): void => {
    seq.cancel()
    setPlaying(false)
    setStep((s) => Math.min(s + 1, last))
  }, [seq, last])

  const goto = useCallback(
    (i: number): void => {
      seq.cancel()
      setPlaying(false)
      setStep(Math.max(0, Math.min(i, last)))
    },
    [seq, last]
  )

  const reset = useCallback((): void => {
    seq.cancel()
    setPlaying(false)
    setEpoch((e) => e + 1)
    setStep(0)
  }, [seq])

  const play = useCallback((): void => {
    setEpoch((e) => e + 1)
    setStep(0)
    setPlaying(true)
    seq.run(async ({ wait }) => {
      for (let i = 0; i < last; i += 1) {
        await wait(dwell[i] ?? 1000)
        setStep(i + 1)
      }
      setPlaying(false)
    })
  }, [seq, dwell, last])

  return useMemo(
    () => ({ step, playing, epoch, next, goto, reset, play }),
    [step, playing, epoch, next, goto, reset, play]
  )
}
