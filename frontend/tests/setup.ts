// Vitest 全局 setup（vitest.config.ts setupFiles 引用）。
//
// 强制 happy-dom 组件测试环境上报 `prefers-reduced-motion: reduce`，使所有
// GSAP 动画（useReducedMotion / useExitAnimation / 各组件进场）在测试里走
// reduced-motion 短路而 no-op —— 组件测试断言的是最终可见 DOM，而非动画中途
// 的 visibility:hidden 态（happy-dom 不会自动推进 GSAP 的 rAF timeline，元素
// 会停在进场起始的隐藏态，导致 testing-library 的 getByRole 找不到元素）。
//
// node 环境的测试（无 window）自动跳过。需要测真实动画路径的用例（见
// tests/shared/useExitAnimation.test.tsx）在 beforeEach 里用 vi.stubGlobal
// 自行覆盖 matchMedia，优先级高于本 setup。

// localStorage 补位（Node ≥22 起必要）：Node 自己在 globalThis 上定义了一个 `localStorage`
// own property，不带 `--localstorage-file` 时它的值是 **undefined**。vitest 建 happy-dom 环境时
// 不会覆盖 globalThis 上已存在的 key，于是 happy-dom 自带的那份被这个 undefined 挡掉，
// `window.localStorage` 变成 undefined —— 直接调它的测试当场 TypeError（不是断言失败，是
// beforeEach 就炸，看起来像功能坏了）。sessionStorage 没这问题：Node 那份是纯内存的，能用。
//
// 每个测试文件跑在独立 fork 里，所以这份内存实现天然按文件隔离；同一文件内跨 mount 保持，
// 正是「点掉之后重新挂载也不再出现」这类用例需要的语义。
if (typeof window !== 'undefined' && !window.localStorage) {
  const store = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      get length(): number {
        return store.size
      },
      key: (index: number): string | null => [...store.keys()][index] ?? null,
      getItem: (key: string): string | null => store.get(String(key)) ?? null,
      setItem: (key: string, value: string): void => void store.set(String(key), String(value)),
      removeItem: (key: string): void => void store.delete(String(key)),
      clear: (): void => store.clear()
    } satisfies Storage
  })
}

if (typeof window !== 'undefined') {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false
  })) as unknown as typeof window.matchMedia
}

// 测试不能碰到本机正在运行的后台（API 8200、AI 网关 8300）：组件挂载时漏打桩的请求会
// 读写真实数据，例如把通知标成已读。没打桩的 fetch 按断网处理；用例自己的
// vi.stubGlobal / vi.spyOn 照常覆盖，unstub 之后回到这里。
// node 环境里有用例会在本机起临时服务，只放行这两个端口以外的本机地址。
const realFetch = globalThis.fetch
const nodeEnv = typeof window === 'undefined' // 有用例会临时假造 window，不能等到请求时再判断
const APP_PORTS = new Set(['8200', '8300'])
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const raw = input instanceof Request ? input.url : String(input)
  if (nodeEnv && URL.canParse(raw)) {
    const { hostname, port } = new URL(raw)
    if (LOOPBACK.has(hostname) && !APP_PORTS.has(port)) return realFetch(input, init)
  }
  throw new TypeError(`Failed to fetch (tests run offline, stub this request): ${raw}`)
}) as typeof fetch
