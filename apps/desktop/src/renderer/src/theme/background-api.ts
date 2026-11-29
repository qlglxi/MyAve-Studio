/**
 * 背景图 IPC 桥（P2-T06）
 *
 * 和主题那份（theme/api.ts）一个套路：把 preload 暴露的 `window.myave.*` 包成界面认的接口，
 * 界面本身不认识 IPC，也拿不到路径 —— 它只会说「列出可选背景图」「选这张」「导入一张」「删这张」。
 */
import type { BackgroundResult } from '@shared/backgrounds'

/** preload 没加载好时的兜底（理论上不会发生；发生了也不能白屏） */
function unavailable(): { ok: false; error: string } {
  return { ok: false, error: '应用接口没准备好（preload 未加载）' }
}

export interface BackgroundApi {
  list: () => Promise<BackgroundResult>
  select: (ref: string) => Promise<BackgroundResult>
  /** 导入走主进程的原生选文件对话框：**渲染层拿不到也传不了路径** */
  importOne: () => Promise<BackgroundResult>
  remove: (ref: string) => Promise<BackgroundResult>
}

export const backgroundApi: BackgroundApi = {
  list(): Promise<BackgroundResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.listBackgrounds()
  },
  select(ref: string): Promise<BackgroundResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.setBackground(ref)
  },
  importOne(): Promise<BackgroundResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.importBackground()
  },
  remove(ref: string): Promise<BackgroundResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.removeBackground(ref)
  }
}
