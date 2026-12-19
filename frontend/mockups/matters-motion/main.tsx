import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import '../../src/electron/renderer/index.css'
import './mockup.css'
import { bootWithHot } from './lab/hot'
import { LabShell } from './lab/Shell'
import { initLabStore, useLabStore } from './lab/store'
import { applyTheme } from './lab/theme'

// 托管环境发新版时会重载页面：先等它交回上一版的状态，再启动。
bootWithHot((data) => {
  initLabStore(data)
  const { theme, accent } = useLabStore.getState().ui
  applyTheme(theme, accent)
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <LabShell />
    </StrictMode>
  )
})
