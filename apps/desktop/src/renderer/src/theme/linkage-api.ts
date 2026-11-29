/**
 * 三合一联动的 IPC 桥（P2-T08）
 *
 * 和 theme/api.ts 一个套路：渲染层只表达"哪一项"与"跟不跟主题"，
 * 说不出键名、路径、SQL。开关的真相源在主进程的 settings 表里。
 */
import type { LinkableItem, ThemeLinkageResult } from '@shared/types'

/** preload 没加载好时的兜底（理论上不该发生；发生了也不能白屏） */
function unavailable(): { ok: false; error: string } {
  return { ok: false, error: '应用接口没准备好（preload 未加载）' }
}

export interface LinkageApi {
  get: () => Promise<ThemeLinkageResult>
  set: (item: LinkableItem, linked: boolean) => Promise<ThemeLinkageResult>
}

export const linkageApi: LinkageApi = {
  get(): Promise<ThemeLinkageResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.getThemeLinkage()
  },
  set(item: LinkableItem, linked: boolean): Promise<ThemeLinkageResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.setThemeLinkage(item, linked)
  }
}
