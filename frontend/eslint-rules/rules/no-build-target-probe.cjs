// 平台能力只从 @shared/lib/caps 读（caps.<id>、capReason），组件不自己判断构建目标。
// 这样菜单、⌘K、键位提示和空态文案看的是同一张表，web 版做不了的事要么不出现，要么灰显并说明原因。

const { createBaseline, relPathOf, BASELINE_MESSAGES } = require('../lib/baseline.cjs')
const { calleeName, propName, fileMatches } = require('../lib/ast.cjs')

const BASELINE_FILE = 'build-target-baseline.json'

const ALLOW_ENV = [
  /^src\/shared\/lib\/(buildTarget|caps|apiBaseUrl)\.ts$/,
  /^src\/shared\/api\/factory\.ts$/
]
const ALLOW_IS_WEB_CALL = [
  /^src\/shared\/lib\/(buildTarget|caps)\.ts$/,
  /^src\/shared\/keymap\.ts$/
]
const ALLOW_LOCAL_COPY = [/^src\/shared\/lib\/buildTarget\.ts$/]
// 这几类文件负责选通道（IPC 还是 HTTP），不是在判断能力。
const ALLOW_IPC_PROBE = [/Ipc\.ts$/, /(^|\/)ipc\/client\.ts$/, /^src\/shared\/lib\/caps\.ts$/]
const IPC_PROBE_SCOPE = /^src\/shared\/(components|assistant)\//
// 首次引导只在桌面端运行。
const EXEMPT_FILES = [/^src\/electron\/renderer\/onboarding\//]
const LOCAL_COPY_NAMES = new Set(['isWebBuild', 'resolveBuildTarget'])

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Read platform capabilities from @shared/lib/caps, not the build target.'
    },
    messages: {
      envProbe:
        'Reading VITE_BUILD_TARGET directly — use caps.<id> / capReason() from @shared/lib/caps.',
      isWebBuildCall:
        'isWebBuild() in a component — ask caps.<id> for the capability you actually need.',
      localCopy:
        'Local copy of {{name}}() — the build target is resolved once in @shared/lib/buildTarget; components read @shared/lib/caps.',
      ipcProbe:
        'canInvokeElectronIpc() used as a capability check — use caps.<id> (e.g. caps.nativeFiles) and capReason().',
      ...BASELINE_MESSAGES
    },
    schema: []
  },
  create(context) {
    const file = relPathOf(context)
    if (fileMatches(file, EXEMPT_FILES)) return {}
    const baseline = createBaseline(context, BASELINE_FILE)

    const checkEnv = !fileMatches(file, ALLOW_ENV)
    const checkCall = !fileMatches(file, ALLOW_IS_WEB_CALL)
    const checkCopy = !fileMatches(file, ALLOW_LOCAL_COPY)
    const checkIpc = IPC_PROBE_SCOPE.test(file) && !fileMatches(file, ALLOW_IPC_PROBE)

    function localCopy(node, name) {
      if (checkCopy && LOCAL_COPY_NAMES.has(name)) {
        baseline.hit({ node, messageId: 'localCopy', data: { name } })
      }
    }

    return {
      'Program:exit': baseline.exit,
      MemberExpression(node) {
        if (checkEnv && propName(node) === 'VITE_BUILD_TARGET') {
          baseline.hit({ node, messageId: 'envProbe' })
        }
      },
      CallExpression(node) {
        const name = calleeName(node)
        if (checkCall && name === 'isWebBuild') {
          baseline.hit({ node, messageId: 'isWebBuildCall' })
        } else if (checkIpc && name === 'canInvokeElectronIpc') {
          baseline.hit({ node, messageId: 'ipcProbe' })
        }
      },
      FunctionDeclaration(node) {
        if (node.id) localCopy(node, node.id.name)
      },
      VariableDeclarator(node) {
        const init = node.init
        if (
          node.id.type === 'Identifier' &&
          (init?.type === 'ArrowFunctionExpression' || init?.type === 'FunctionExpression')
        ) {
          localCopy(node, node.id.name)
        }
      }
    }
  }
}

module.exports.baselineFile = BASELINE_FILE
