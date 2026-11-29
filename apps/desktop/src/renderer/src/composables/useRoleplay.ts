/**
 * 角色扮演配置的状态机（P4-T08）
 *
 * 三份配置（世界书 / 用户设定 / 表情包）都是「读整份 → 界面上改 → 存整份」，
 * 所以这里共用一套 loading / saving / error / fieldError / notice。
 *
 * 两条约定：
 *   · **存成功才替换本地值**：主进程会顺手做一遍校验/规范化，以它回来的为准；
 *   · **字段错误要留得住**：`field` 是 `entries[2].content` 这种路径，界面据此把红字贴到对应输入框，
 *     所以 error 与 field 分开存，不合并成一句话。
 */
import { ref, type Ref } from 'vue'
import { roleplayApi, type RoleplayApi } from '@renderer/theme/roleplay-api'
import { DEFAULT_STICKER_PACKS, type StickerPack } from '@shared/stickers'
import { DEFAULT_USER_PROFILE, type UserProfile } from '@shared/user-profile'
import { DEFAULT_WORLDBOOK, DEFAULT_WORLDBOOK_IDS, type WorldbookEntry } from '@shared/worldbook'

export interface RoleplayState {
  entries: Ref<WorldbookEntry[]>
  defaults: Ref<string[]>
  profile: Ref<UserProfile>
  packs: Ref<StickerPack[]>
  loading: Ref<boolean>
  saving: Ref<boolean>
  error: Ref<string | null>
  /** 校验失败的字段路径（`entries[i].xxx` / `nickname`），没有就是 null */
  fieldError: Ref<string | null>
  notice: Ref<string | null>
  load: () => Promise<void>
  saveWorldbook: (entries: WorldbookEntry[]) => Promise<boolean>
  resetWorldbook: () => Promise<boolean>
  saveProfile: (profile: UserProfile) => Promise<boolean>
  saveStickers: (packs: StickerPack[]) => Promise<boolean>
  /** 这个角色有多少条台词可用（只读统计；失败就安静地回 0） */
  voiceTotal: (characterId: number) => Promise<number>
}

const cloneEntries = (entries: readonly WorldbookEntry[]): WorldbookEntry[] =>
  entries.map((entry) => ({ ...entry, keys: [...entry.keys] }))

export function createRoleplay(api: RoleplayApi): RoleplayState {
  const entries = ref<WorldbookEntry[]>(cloneEntries(DEFAULT_WORLDBOOK))
  const defaults = ref<string[]>([...DEFAULT_WORLDBOOK_IDS])
  const profile = ref<UserProfile>({ ...DEFAULT_USER_PROFILE })
  const packs = ref<StickerPack[]>(DEFAULT_STICKER_PACKS.map((pack) => ({ ...pack, items: [...pack.items] })))
  const loading = ref(false)
  const saving = ref(false)
  const error = ref<string | null>(null)
  const fieldError = ref<string | null>(null)
  const notice = ref<string | null>(null)

  function clear(): void {
    error.value = null
    fieldError.value = null
    notice.value = null
  }

  async function load(): Promise<void> {
    loading.value = true
    clear()
    try {
      const [book, user, stickers] = await Promise.all([api.readWorldbook(), api.readProfile(), api.readStickers()])
      if (book.ok) {
        entries.value = book.entries
        defaults.value = book.defaults
      } else {
        error.value = book.error
      }
      if (user.ok) profile.value = user.profile
      else error.value ??= user.error
      if (stickers.ok) packs.value = stickers.packs
      else error.value ??= stickers.error
    } finally {
      loading.value = false
    }
  }

  async function saveWorldbook(next: WorldbookEntry[]): Promise<boolean> {
    saving.value = true
    clear()
    try {
      const result = await api.saveWorldbook({ entries: next })
      if (!result.ok) {
        error.value = result.error
        fieldError.value = result.field ?? null
        return false
      }
      entries.value = result.entries
      notice.value = '世界书存好了'
      return true
    } finally {
      saving.value = false
    }
  }

  async function resetWorldbook(): Promise<boolean> {
    saving.value = true
    clear()
    try {
      const result = await api.resetWorldbook()
      if (!result.ok) {
        error.value = result.error
        return false
      }
      entries.value = result.entries
      notice.value = '已恢复默认背景'
      return true
    } finally {
      saving.value = false
    }
  }

  async function saveProfile(next: UserProfile): Promise<boolean> {
    saving.value = true
    clear()
    try {
      const result = await api.saveProfile({ profile: next })
      if (!result.ok) {
        error.value = result.error
        fieldError.value = result.field ?? null
        return false
      }
      profile.value = result.profile
      notice.value = '设定存好了'
      return true
    } finally {
      saving.value = false
    }
  }

  async function saveStickers(next: StickerPack[]): Promise<boolean> {
    saving.value = true
    clear()
    try {
      const result = await api.saveStickers({ packs: next })
      if (!result.ok) {
        error.value = result.error
        return false
      }
      packs.value = result.packs
      notice.value = '表情包存好了'
      return true
    } finally {
      saving.value = false
    }
  }

  async function voiceTotal(characterId: number): Promise<number> {
    const result = await api.voiceTotal({ characterId })
    return result.ok ? result.total : 0
  }

  return {
    entries,
    defaults,
    profile,
    packs,
    loading,
    saving,
    error,
    fieldError,
    notice,
    load,
    saveWorldbook,
    resetWorldbook,
    saveProfile,
    saveStickers,
    voiceTotal
  }
}

let sharedState: RoleplayState | null = null

/** 全应用共用一份（聊天页与设置面板看的是同一份配置） */
export function useRoleplay(): RoleplayState {
  sharedState ??= createRoleplay(roleplayApi)
  return sharedState
}
