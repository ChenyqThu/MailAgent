import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { expect, test } from 'vitest'

// 首帧主题脚本是内联的，CSP 只按哈希放行它。改了脚本不更新哈希，浏览器会直接拦掉，
// 首帧就停在默认主题上，页面本身看不出报错。
test.each(['src/electron/renderer/index.html', 'src/web/index.html'])(
  '%s 的内联脚本都在 CSP 的哈希清单里',
  (file) => {
    const html = readFileSync(resolve(process.cwd(), file), 'utf8')
    const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? ''
    const scriptSrc = csp.split(';').find((part) => part.trim().startsWith('script-src')) ?? ''
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
    expect(scripts.length).toBeGreaterThan(0)
    for (const script of scripts) {
      const hash = createHash('sha256').update(script).digest('base64')
      expect(scriptSrc).toContain(`'sha256-${hash}'`)
    }
  }
)
