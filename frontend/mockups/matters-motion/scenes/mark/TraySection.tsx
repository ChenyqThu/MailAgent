// 托盘图标：深色和浅色两条菜单栏示意条，按 16、18、22 px 各摆六个（三态 × 免打扰有无），
// 下面再放大到 64 px 看形状。

import { cn } from '@shared/lib/cn'

import {
  TRAY_STATES,
  TRAY_STATE_NAME,
  TrayGlyph,
  type TraySize
} from '../../parts/TrayGlyph'
import { MenuBar } from './Contexts'
import { useLoopOwner } from './shared'

const SIZES: readonly TraySize[] = [16, 18, 22]
const VARIANTS = TRAY_STATES.flatMap((state) => [
  { state, dnd: false },
  { state, dnd: true }
])

export function TraySection(): React.JSX.Element {
  const { owner, setOwner } = useLoopOwner()
  return (
    <div
      className={cn('mk-panel rounded-[var(--r-card)] border border-ink-border/50 p-3', owner === 'tray' && 'mk-owner')}
      onPointerDown={() => setOwner('tray')}
      data-tray-section=""
    >
      <div className="space-y-2">
        {(['dark', 'light'] as const).map((tone) => (
          <MenuBar
            key={tone}
            tone={tone}
            bare
            right={
              <span className="flex items-center gap-6">
                {SIZES.map((size) => (
                  <span key={size} className="flex items-center gap-2.5" data-tray-size={size}>
                    <span className="mk-bar-dim w-5 text-[10px] tabular-nums">{size}</span>
                    {VARIANTS.map((v) => (
                      <TrayGlyph
                        key={`${v.state}-${v.dnd}`}
                        state={v.state}
                        size={size}
                        dnd={v.dnd}
                        animated={owner === 'tray' && v.state === 'working' && !v.dnd}
                      />
                    ))}
                  </span>
                ))}
              </span>
            }
          />
        ))}
      </div>
      <p className="mt-2 text-micro text-ink-fg-3">
        每组依次是：平静、平静加免打扰、工作中、工作中加免打扰、需要我、需要我加免打扰。单色，用形状区分，不靠颜色。
      </p>

      <div className="mt-3 grid grid-cols-2 gap-2">
        {(['dark', 'light'] as const).map((tone) => (
          <div
            key={tone}
            className="mk-loupe flex items-center justify-around rounded-[var(--r-ctl)] px-3 py-3"
            data-tone={tone}
          >
            {VARIANTS.filter((v) => !v.dnd).map((v) => (
              <span key={v.state} className="flex flex-col items-center gap-1.5">
                <TrayGlyph state={v.state} size={22} className="!h-14 !w-14" />
                <span className="text-[10px] opacity-60">{TRAY_STATE_NAME[v.state]}</span>
              </span>
            ))}
            <span className="flex flex-col items-center gap-1.5">
              <TrayGlyph state="calm" size={22} dnd className="!h-14 !w-14" />
              <span className="text-[10px] opacity-60">免打扰</span>
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
