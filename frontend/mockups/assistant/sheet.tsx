import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './shell.css'
// 带扩展名：macOS 不分大小写，裸写 './Agents' 会解析到 agents.ts
import AgentsPage from './Agents.jsx'
import { BotPerf, BotSheet } from './BotSheet'

// ?theme=dark 看深色；?only=shapes|states 只看一半；?page=agents 在仿真窗口里单看智能体页；
// ?live=4 是开销测试页
const params = new URLSearchParams(location.search)
const agents = params.get('page') === 'agents'
const live = params.get('live')
document.documentElement.dataset.theme = params.get('theme') ?? 'light'
if (!agents) document.body.style.overflow = 'auto'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {agents ? (
      <div className="desk" style={{ height: '100vh', paddingBottom: 10 }}>
        <div className="win">
          <div className="top" />
          <div className="body">
            <div className="rail" />
            <div className="canvas">
              <AgentsPage />
            </div>
          </div>
        </div>
      </div>
    ) : live !== null ? (
      <BotPerf live={Number(live)} />
    ) : (
      <BotSheet only={params.get('only') ?? 'all'} />
    )}
  </StrictMode>
)
