// 网页入口只有主窗口。带桌面版的窗口参数时改走桌面入口，由它自己选菜单栏小窗、引导或浮层。
const query = new URLSearchParams(window.location.search)
const standalone = ['tray', 'onboarding', 'cuOverlay'].some((key) => query.has(key))

// 两个 import 分开包在函数里：直接写成三元表达式会被压缩器并成一次调用，桌面入口的样式就不加载了。
const load = standalone
  ? () => import('../../../src/electron/renderer/main')
  : // @ts-expect-error 加上 ?app，vite.config.ts 才不会把它又换成这个文件
    () => import('../../../src/web/main?app')
void load()
