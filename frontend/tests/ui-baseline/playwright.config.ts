// 界面基准对比。用法见同目录 README.md。
import { fileURLToPath } from 'node:url'

import { defineConfig } from '@playwright/test'

import { chromiumPath } from './lib/browser'
import { API_PORT, APP_URL, TIMEZONE, WEB_PORT } from './lib/constants'
import { WIDE } from './lib/test'

const frontend = fileURLToPath(new URL('../..', import.meta.url))
const preview = `./node_modules/.bin/vite preview -c tests/ui-baseline/vite.config.ts --port ${WEB_PORT} --strictPort --host 127.0.0.1`
const build = './node_modules/.bin/vite build -c tests/ui-baseline/vite.config.ts --logLevel error'

export default defineConfig({
  testDir: './states',
  outputDir: './.output/results',
  snapshotPathTemplate: '{testDir}/../.output/shots/{arg}{ext}',
  reporter: [
    ['list'],
    ['html', { outputFolder: './.output/report', open: 'never' }],
    ['./lib/reporter.ts']
  ],
  fullyParallel: true,
  workers: Number(process.env.UIB_WORKERS ?? 2),
  // 超时放宽：机器上常有别的构建和测试在跑。
  timeout: 180_000,
  expect: {
    timeout: 15_000,
    toHaveScreenshot: { animations: 'disabled', caret: 'hide', scale: 'css' }
  },
  use: {
    viewport: WIDE,
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    timezoneId: TIMEZONE,
    colorScheme: 'light',
    contextOptions: { reducedMotion: 'reduce' },
    serviceWorkers: 'block',
    actionTimeout: 20_000,
    launchOptions: { executablePath: chromiumPath() }
  },
  webServer: [
    {
      command: '../venv/bin/python -B tests/ui-baseline/backend/serve.py',
      cwd: frontend,
      url: `http://127.0.0.1:${API_PORT}/api/notifications`,
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'ignore'
    },
    {
      // UIB_SKIP_BUILD=1 复用上次的构建。
      command: process.env.UIB_SKIP_BUILD ? preview : `${build} && ${preview}`,
      cwd: frontend,
      url: APP_URL,
      reuseExistingServer: false,
      timeout: 420_000,
      stdout: 'ignore'
    }
  ]
})
