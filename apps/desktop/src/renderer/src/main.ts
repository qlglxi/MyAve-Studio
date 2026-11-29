import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import { initTheme } from './composables/useTheme'
import './theme/fonts.css'
import './theme/tokens.css'

// 主题令牌的真相源搬到了 src/renderer/src/theme/（P2-T04）；
// styles/tokens.css 保留为再导出，免得后来的人按老路径 import 拿到空文件。
import './styles/tokens.css'

// 全局基线（黑边修复）：html/body 归零 margin/padding + 补上主题底色。
// 必须在令牌之后 import —— 它引用的 var(--myave-*) 由 tokens.css 定义。
import './styles/base.css'

// 字体与令牌都从 theme/ 下取：
//   fonts.css  = 随包分发的三款子集字体的 @font-face（主人圈定的"方案 C · 柔和圆体"，约 2MB）
//   tokens.css = 颜色 / 字体栈 / 阴影 / 圆角的变量定义
// 两个都只 import 一次，样式顺序（先声明字体、后定字体栈）不影响结果。

// 壳层入口（P2-T01）：只做「贴主题 + 挂载 + 挂路由」，没有任何业务逻辑。
// initTheme() 必须在 mount 之前跑：先把 data-theme 贴到 <html> 上，免得先闪一下默认主题。
initTheme()
createApp(App).use(router).mount('#app')

/**
 * 桌宠右键菜单说「打开聊天 / 台词库」时，主进程把目标页发过来（DP-05）。
 *
 * 为什么挂在这里而不是某个视图里：主窗口可能停在任意一页，
 * 而这件事只跟"壳"有关（换页），跟具体页面无关；挂一次、活整个窗口生命周期即可。
 */
window.myave?.onNavigate?.((payload) => {
  const page = payload.page
  if (page === 'chat' || page === 'lines' || page === 'theme' || page === 'workbench' || page === 'settings') {
    window.location.hash = `#/${page}`
  }
})

/**
 * 全局异常兜底（第 7 周辅助功能）：渲染层没接住的错误也要在日志里留一行。
 *
 * 只上报、不拦截也不吞 —— 该坏的照坏，但 `app-YYYYMMDD.log` 里能查到时间和堆栈。
 * 上限 20 条：万一错误在渲染循环里反复触发，不能让日志把盘写满、把 IPC 堵死。
 */
let reportedErrors = 0
const REPORT_LIMIT = 20
function reportRendererError(message: string, stack?: string, source?: string): void {
  if (reportedErrors >= REPORT_LIMIT) return
  reportedErrors += 1
  try {
    window.myave?.reportRendererError({ message, stack, source })
  } catch {
    // 上报本身失败就到此为止，绝不再递归报错
  }
}

window.addEventListener('error', (event) => {
  const err = event as ErrorEvent
  const where = err.filename ? `${err.filename}:${err.lineno ?? 0}` : undefined
  reportRendererError(err.message || '未知错误', err.error instanceof Error ? err.error.stack : undefined, where)
})

window.addEventListener('unhandledrejection', (event) => {
  const reason = (event as PromiseRejectionEvent).reason
  const message = reason instanceof Error ? reason.message : String(reason)
  reportRendererError(message, reason instanceof Error ? reason.stack : undefined, 'unhandledrejection')
})
