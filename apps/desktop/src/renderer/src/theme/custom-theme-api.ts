/**
 * 自定义主题 IPC 桥（P2-T09）
 *
 * 和 theme/api.ts 一个套路：把 preload 暴露的 `window.myave.*` 包成界面认的接口。
 * 界面只会说「列出方案」「存一套（名字 + 颜色）」「删这套」「用这套」——
 * 说不出键名，也说不出样式字符串（颜色在主进程再过一次白名单）。
 */
import type { CustomThemeResult } from '@shared/custom-theme'

/** preload 没加载好时的兜底（理论上不该发生；发生了也不能白屏） */
function unavailable(): { ok: false; error: string } {
  return { ok: false, error: '应用接口没准备好（preload 未加载）' }
}

export interface CustomThemeApi {
  list: () => Promise<CustomThemeResult>
  save: (payload: { id?: string; name: string; tokens: Record<string, string> }) => Promise<CustomThemeResult>
  remove: (id: string) => Promise<CustomThemeResult>
  apply: (id: string) => Promise<CustomThemeResult>
}

export const customThemeApi: CustomThemeApi = {
  list(): Promise<CustomThemeResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.listCustomThemes()
  },
  save(payload: { id?: string; name: string; tokens: Record<string, string> }): Promise<CustomThemeResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.saveCustomTheme(payload)
  },
  remove(id: string): Promise<CustomThemeResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.deleteCustomTheme(id)
  },
  apply(id: string): Promise<CustomThemeResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.applyCustomTheme(id)
  }
}
