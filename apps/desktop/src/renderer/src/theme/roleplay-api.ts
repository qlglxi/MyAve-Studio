/**
 * 角色扮演配置的 IPC 桥（P4-T08）
 *
 * 只把 preload 暴露的 `window.myave.roleplay*` 包成界面认的接口。
 * 状态机在 composables/useRoleplay.ts（可注入假 api 自检）。
 *
 * 界面能表达的只有：读整份 / 存整份 / 恢复默认。
 * 拼提示词、排序、预算都在主进程 —— 这里递不进去单个条目的"权重"之类的东西。
 */
import type {
  RoleplayProfileResult,
  RoleplayStickersResult,
  RoleplayVoiceResult,
  RoleplayWorldbookResult
} from '@shared/chat'

function unavailable(): { ok: false; error: string } {
  return { ok: false, error: '应用接口没准备好（preload 未加载）' }
}

export interface RoleplayApi {
  readWorldbook: () => Promise<RoleplayWorldbookResult>
  saveWorldbook: (input: { entries: unknown }) => Promise<RoleplayWorldbookResult>
  resetWorldbook: () => Promise<RoleplayWorldbookResult>
  readProfile: () => Promise<RoleplayProfileResult>
  saveProfile: (input: { profile: unknown }) => Promise<RoleplayProfileResult>
  readStickers: () => Promise<RoleplayStickersResult>
  saveStickers: (input: { packs: unknown }) => Promise<RoleplayStickersResult>
  voiceTotal: (input: { characterId: number }) => Promise<RoleplayVoiceResult>
}

export const roleplayApi: RoleplayApi = {
  readWorldbook() {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.roleplayWorldbook()
  },
  saveWorldbook(input) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.roleplayWorldbookSave(input)
  },
  resetWorldbook() {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.roleplayWorldbookReset()
  },
  readProfile() {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.roleplayProfile()
  },
  saveProfile(input) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.roleplayProfileSave(input)
  },
  readStickers() {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.roleplayStickers()
  },
  saveStickers(input) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.roleplayStickersSave(input)
  },
  voiceTotal(input) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.roleplayVoice(input)
  }
}
