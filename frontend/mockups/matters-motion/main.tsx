import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import i18n from '@shared/i18n'

import '../../src/electron/renderer/index.css'
import './mockup.css'
import { bootWithHot } from './lab/hot'
import { LabShell } from './lab/Shell'
import { initLabStore, useLabStore } from './lab/store'
import { applyTheme } from './lab/theme'

// 托管环境发新版时会重载页面：先等它交回上一版的状态，再启动。
// 共享组件和聊天侧的真实组件都用 t() 取文案，界面语言固定中文，切好再渲染，免得先闪出英文。
bootWithHot((data) => {
  initLabStore(data)
  const { theme, accent } = useLabStore.getState().ui
  applyTheme(theme, accent)
  void i18n.changeLanguage('zh-CN').then(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <LabShell />
      </StrictMode>
    )
  })
})
