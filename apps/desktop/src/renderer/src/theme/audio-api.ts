/**
 * 背景音乐 IPC 桥（P2-T07）
 *
 * 和背景图那份（theme/background-api.ts）一个套路：把 preload 暴露的 `window.myave.*`
 * 包成界面认的接口。界面本身不认识 IPC，也拿不到路径 —— 它只会说
 * 「列出可选曲子」「选这首」「导入一首」「删这首」「音量/静音/循环改成这样」。
 */
import type { AudioResult } from '@shared/audio'

/** preload 没加载好时的兜底（理论上不会发生；发生了也不能白屏） */
function unavailable(): { ok: false; error: string } {
  return { ok: false, error: '应用接口没准备好（preload 未加载）' }
}

export interface AudioApi {
  list: () => Promise<AudioResult>
  select: (ref: string) => Promise<AudioResult>
  /** 导入走主进程的原生选文件对话框：**渲染层拿不到也传不了路径** */
  importOne: () => Promise<AudioResult>
  remove: (ref: string) => Promise<AudioResult>
  setPrefs: (patch: { volume?: number; muted?: boolean; loop?: boolean }) => Promise<AudioResult>
}

export const audioApi: AudioApi = {
  list(): Promise<AudioResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.listAudio()
  },
  select(ref: string): Promise<AudioResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.setAudio(ref)
  },
  importOne(): Promise<AudioResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.importAudio()
  },
  remove(ref: string): Promise<AudioResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.removeAudio(ref)
  },
  setPrefs(patch: { volume?: number; muted?: boolean; loop?: boolean }): Promise<AudioResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.setAudioPrefs(patch)
  }
}
