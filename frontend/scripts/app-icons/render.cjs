// build.py 调用：把目录里的 .svg 批量渲染成 1024px 透明底 PNG：node render.cjs <目录>
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright')

;(async () => {
  const dir = path.resolve(process.argv[2])
  const browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } })
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.svg'))) {
    await page.setContent(`<style>*{margin:0}svg{display:block}</style>${fs.readFileSync(path.join(dir, f), 'utf8')}`)
    await page.screenshot({ path: path.join(dir, f.replace(/svg$/, 'png')), omitBackground: true })
  }
  await browser.close()
})()
