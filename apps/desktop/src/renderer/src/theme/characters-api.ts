/**
 * 角色管理的 IPC 桥（P4-T04 / T06）
 *
 * 与其它 api 桥一样，只做"把 preload 包成界面认的接口"。
 * 状态机在 composables/useCharacters.ts。
 */
import type {
  CharacterDraftResult,
  CharacterExportResult,
  CharacterImportResult,
  CharacterOkResult,
  CharacterRecord,
  CharactersResult
} from '@shared/characters'

function unavailable(): { ok: false; error: string } {
  return { ok: false, error: '应用接口没准备好（preload 未加载）' }
}

export interface CharactersApi {
  list: () => Promise<CharactersResult>
  read: (id: number) => Promise<{ ok: true; record: CharacterRecord } | { ok: false; error: string }>
  save: (draft: unknown) => Promise<CharacterDraftResult>
  remove: (id: number) => Promise<CharacterOkResult>
  importCards: () => Promise<CharacterImportResult>
  exportCards: (ids?: number[]) => Promise<CharacterExportResult>
}

export const charactersApi: CharactersApi = {
  list() {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.charactersList()
  },
  read(id) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.characterRead({ id })
  },
  save(draft) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.characterSave({ draft })
  },
  remove(id) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.characterDelete({ id })
  },
  importCards() {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.charactersImport()
  },
  exportCards(ids) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.charactersExport({ ids })
  }
}
