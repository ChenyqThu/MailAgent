// GSAP 初始化层 — 全项目 GSAP 动效的唯一入口。
//
// 红线：时长和曲线只从 @shared/lib/motion-tokens 取，组件里不写字面量；
// GSAP 侧只注册一条 standard 曲线。禁止在各组件里散落 registerPlugin / 重复定义曲线。
// 所有动画 import 自此层。

import gsap from 'gsap'
import { useGSAP } from '@gsap/react'
import { Flip } from 'gsap/Flip'
import { CustomEase } from 'gsap/CustomEase'
import { ScrollToPlugin } from 'gsap/ScrollToPlugin'

import { DUR, EASE_STANDARD } from './motion-tokens'

gsap.registerPlugin(useGSAP, Flip, CustomEase, ScrollToPlugin)

// 唯一曲线 cubic-bezier(0.4,0,0.2,1)（Material standard）。精确复刻而非
// power2.out 近似。曲线收口裁决 = 全回归单 standard 曲线（不引入第二曲线）。
CustomEase.create('standard', EASE_STANDARD.join(','))

// 项目级默认：锁死 one-curve + base 时长，组件不传 ease/duration 时自动合规。
gsap.defaults({ ease: 'standard', duration: DUR.base })

export { DUR, gsap, useGSAP, Flip }
