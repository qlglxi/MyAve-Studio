/**
 * 主题 IPC 桥（P2-T05）
 *
 * 只做一件事：把 preload 暴露的 `window.myave.*` 包成主题控制器认的接口。
 * 控制器本身（theme/index.ts）是纯逻辑、可在普通 node 里自检；
 * 真正碰 IPC 的只有这里 —— 于是"逻辑对不对"和"通道通不通"能分开验。
 */
import type { ThemeResult, ThemeShortcutStatus } from '@shared/types'
import type { ThemeName } from '@shared/theme'
import type { ThemeControllerApi } from '@renderer/theme'

/** 渲染层拿不到 window.myave 时的兜底（理论上不该发生；发生了也不能白屏） */
function unavailable(): { ok: false; error: string } {
  return { ok: false, error: '应用接口没准备好（preload 未加载）' }
}

export const themeApi: ThemeControllerApi = {
  getTheme(): Promise<ThemeResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.getTheme()
  },

  setTheme(theme: ThemeName): Promise<ThemeResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.setTheme(theme)
  },

  getThemeShortcutStatus(): Promise<ThemeShortcutStatus> {
    if (!window.myave) return Promise.resolve({ available: false, error: '应用接口没准备好（preload 未加载）' })
    return window.myave.getThemeShortcutStatus()
  },

  onThemeToggle(callback: () => void): () => void {
    if (!window.myave) return () => undefined
    return window.myave.onThemeToggle(callback)
  }
}
