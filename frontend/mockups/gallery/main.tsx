import './look'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import '../../src/electron/renderer/index.css'
import './next.css'
import './gallery.css'
import i18n from '@shared/i18n'
import { TooltipProvider } from '@shared/components/ui/tooltip'

import { App } from './App'
import { Frame } from './Frame'
import { frame } from './look'

void i18n.changeLanguage('zh-CN')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TooltipProvider>{frame ? <Frame name={frame} /> : <App />}</TooltipProvider>
  </StrictMode>
)
