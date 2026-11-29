import { reactive, ref, type Ref } from 'vue'
import {
  bootstrapTheme,
  createThemeController,
  currentTheme,
  loadCachedTheme,
  saveCachedTheme,
  THEME_SHORTCUT,
  type ThemeName,
  type ThemeState
} from '@renderer/theme'
import { themeApi } from '@renderer/theme/api'
import { notifyMediaResync } from '@renderer/theme/media-resync'

/**
 * 主题状态（P2-T04 建立，P2-T05 接 DB 持久化 + 全局快捷键）。
 *
 * 单一真相源是**库里的 settings 行**（theme.current）；<html data-theme> 是它的投影，
 * localStorage 只是"第一帧别闪"的缓存。
 *
 * 这里不再自己拍脑袋切换，而是把真实状态机交给 theme/index.ts 的 createThemeController
 * （那个文件可在普通 node 里自检）；本文件只负责：
 *   1. 在应用启动时喂给它真实 IPC（theme/api.ts）并 bootstrap 一次；
 *   2. 把控制器状态镜像成响应式的，给组件用；
 *   3. 全局快捷键抢不到时，补一个**窗口内**的 Ctrl+Shift+T 兜底。
 */

let initialized = false
let controller: ReturnType<typeof createThemeController> | null = null
/** 兜底监听器的卸载函数（只在快捷键不可用时才装） */
let fallbackOff: (() => void) | null = null

/**
 * 上一次"广播过媒体重读"的主题。
 *
 * 为什么不能简单写成 `if (next.theme !== state.theme) notify()`：
 * 主题控制器在**第一次 emit（persistence='saving'）时就已经把 theme 改成新值**了，
 * 等写入成功再 emit（'saved'）时 theme 已经等于 state.theme —— 那样条件永远不成立，
 * 广播一次都发不出去（2026-10-13 被 scripts/linkage-probe.cjs 逮到：切主题后背景/音乐
 * 在主进程换了，渲染层的镜像和 <audio> 的 src 却还是旧的）。
 * 正确的判据是"这个主题我还没广播过"。
 */
let lastNotifiedTheme: ThemeName | null = null

const theme: Ref<ThemeName> = ref(loadCachedTheme())
const state = reactive<ThemeState>({
  theme: loadCachedTheme(),
  persistence: 'idle',
  error: null,
  shortcutAvailable: null,
  shortcutError: null
})

/**
 * 应用启动时调一次（在 createApp().mount() 之前先同步贴一次缓存主题，避免闪白）。
 * 异步部分（问库 + 问快捷键 + 订阅通知）在后台跑，不阻塞首帧。
 */
export function initTheme(): void {
  if (initialized) return
  initialized = true

  const initial = bootstrapTheme()
  theme.value = initial
  state.theme = initial

  controller = createThemeController({
    initialTheme: initial,
    api: themeApi,
    apply: (next) => {
      document.documentElement.dataset.theme = next
    },
    // localStorage 只是"第一帧别闪"的镜像：库里那份才是真相源，所以两边一起更新
    remember: saveCachedTheme,
    changed: (next) => {
      theme.value = next.theme
      state.theme = next.theme
      state.persistence = next.persistence
      state.error = next.error
      state.shortcutAvailable = next.shortcutAvailable
      state.shortcutError = next.shortcutError
      syncFallbackShortcut()
      // 三合一联动（P2-T08）：主题成功落库之后就广播一句"媒体状态可能变了"，
      // 让背景图/音乐那两个镜像去重读（主进程在写主题的同时把它们也换了）。
      // 放在这里而不是主题页里，是为了让**全局快捷键**那条路也覆盖到。
      if (next.persistence === 'saved' && next.theme !== lastNotifiedTheme) {
        lastNotifiedTheme = next.theme
        notifyMediaResync()
      }
    }
  })

  void controller.bootstrap()
}

/**
 * 全局快捷键抢不到时（被别的软件占了），只在**窗口内**补一条 keydown 兜底。
 * 两条同时装会一下切两次，所以这里严格互斥。
 */
function syncFallbackShortcut(): void {
  const needFallback = state.shortcutAvailable === false
  if (needFallback && !fallbackOff) {
    const onKeydown = (event: KeyboardEvent): void => {
      if (event.ctrlKey && event.shiftKey && (event.key === 'T' || event.key === 't')) {
        event.preventDefault()
        controller?.toggle()
      }
    }
    document.addEventListener('keydown', onKeydown)
    fallbackOff = () => document.removeEventListener('keydown', onKeydown)
    return
  }
  if (!needFallback && fallbackOff) {
    fallbackOff()
    fallbackOff = null
  }
}

export function useTheme(): {
  /** 当前主题（响应式） */
  theme: Ref<ThemeName>
  /** 完整状态：保存进度 / 失败原因 / 快捷键可用性 */
  state: ThemeState
  /** 界面文案要用的快捷键（唯一定义处） */
  shortcut: string
  /** 切到指定主题 */
  set: (next: ThemeName) => void
  /** 在两套之间来回切 */
  toggle: () => void
  /** 从 <html> 上重新读一次（比如别处改过属性） */
  sync: () => void
} {
  return {
    theme,
    state,
    shortcut: THEME_SHORTCUT,
    set(next: ThemeName) {
      controller?.set(next)
    },
    toggle() {
      controller?.toggle()
    },
    sync() {
      theme.value = currentTheme()
    }
  }
}
