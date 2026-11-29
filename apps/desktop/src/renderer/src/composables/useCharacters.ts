/**
 * 角色管理的状态机（P4-T04 表单 / P4-T06 导入导出）
 *
 * 规矩：
 *   · 校验失败时**把错误按字段摊开**（fieldErrors），界面上红字贴在对应输入框下面，
 *     不写"输入有误"这种笼统提示（任务书 forbidden）；
 *   · 导入是"能进几张进几张"：坏的那些只进 failed 清单，库不会半死不活（主进程一个事务）；
 *   · 列表每次操作后都用主进程回的那份覆盖 —— 不做"本地先加一条"。
 */
import { ref, type Ref } from 'vue'
import { charactersApi, type CharactersApi } from '@renderer/theme/characters-api'
import type { CharacterImportReport, CharacterRecord, CharacterSummaryRow } from '@shared/characters'

export interface CharactersView {
  list: Ref<CharacterSummaryRow[]>
  /** 正在编辑的那条（null = 没在编辑；slug 为空 = 新建） */
  editing: Ref<CharacterRecord | null>
  /** 字段级错误：key 是字段名 */
  fieldErrors: Ref<Record<string, string>>
  error: Ref<string | null>
  notice: Ref<string | null>
  busy: Ref<boolean>
  /** 最近一次导入的报告 */
  importReport: Ref<CharacterImportReport | null>
  load: () => Promise<void>
  startNew: () => void
  edit: (id: number) => Promise<void>
  cancelEdit: () => void
  save: (draft: unknown) => Promise<boolean>
  remove: (id: number) => Promise<void>
  importCards: () => Promise<void>
  exportCards: (ids?: number[]) => Promise<void>
}

/** 允许注入 api 便于自检 */
export function createCharacters(api: CharactersApi = charactersApi): CharactersView {
  const list = ref<CharacterSummaryRow[]>([])
  const editing = ref<CharacterRecord | null>(null)
  const fieldErrors = ref<Record<string, string>>({})
  const error = ref<string | null>(null)
  const notice = ref<string | null>(null)
  const busy = ref(false)
  const importReport = ref<CharacterImportReport | null>(null)

  function applyCharacters(rows: CharacterSummaryRow[]): void {
    list.value = rows
  }

  return {
    list,
    editing,
    fieldErrors,
    error,
    notice,
    busy,
    importReport,

    async load(): Promise<void> {
      busy.value = true
      error.value = null
      try {
        const result = await api.list()
        if (result.ok) applyCharacters(result.characters)
        else error.value = result.error
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      } finally {
        busy.value = false
      }
    },

    startNew(): void {
      editing.value = {
        id: 0,
        slug: '',
        name: '',
        nameEn: null,
        band: null,
        color: null,
        persona: '',
        greeting: null,
        exampleDialogue: null,
        temperature: 0.8,
        isDefault: false,
        extra: null
      }
      fieldErrors.value = {}
      error.value = null
      notice.value = null
    },

    async edit(id: number): Promise<void> {
      error.value = null
      notice.value = null
      fieldErrors.value = {}
      try {
        const result = await api.read(id)
        if (result.ok) editing.value = result.record
        else error.value = result.error
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      }
    },

    cancelEdit(): void {
      editing.value = null
      fieldErrors.value = {}
      error.value = null
    },

    async save(draft: unknown): Promise<boolean> {
      busy.value = true
      error.value = null
      fieldErrors.value = {}
      notice.value = null
      try {
        const result = await api.save(draft)
        if (result.ok) {
          applyCharacters(result.characters)
          editing.value = null
          notice.value = `已保存角色「${result.savedSlug}」。`
          return true
        }
        if (result.field) {
          fieldErrors.value = { [result.field]: result.error }
        } else {
          error.value = result.error
        }
        return false
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
        return false
      } finally {
        busy.value = false
      }
    },

    async remove(id: number): Promise<void> {
      busy.value = true
      error.value = null
      notice.value = null
      try {
        const result = await api.remove(id)
        if (result.ok) {
          applyCharacters(result.characters)
          notice.value = '角色已删除。'
        } else {
          error.value = result.error
        }
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      } finally {
        busy.value = false
      }
    },

    async importCards(): Promise<void> {
      busy.value = true
      error.value = null
      notice.value = null
      importReport.value = null
      try {
        const result = await api.importCards()
        if (result.ok) {
          applyCharacters(result.characters)
          importReport.value = result.report
          notice.value = `导入完成：新增 ${result.report.inserted}，更新 ${result.report.updated}${
            result.report.failed.length > 0 ? `，${result.report.failed.length} 张没通过` : ''
          }。`
        } else if (result.error.includes('已取消')) {
          notice.value = '这次没有导入（取消选择）。'
        } else {
          error.value = result.error
        }
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      } finally {
        busy.value = false
      }
    },

    async exportCards(ids?: number[]): Promise<void> {
      busy.value = true
      error.value = null
      notice.value = null
      try {
        const result = await api.exportCards(ids)
        if (result.ok) notice.value = `已导出 ${result.count} 张卡到 ${result.filePath}`
        else if (result.error.includes('已取消')) notice.value = '这次没有导出（取消保存）。'
        else error.value = result.error
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      } finally {
        busy.value = false
      }
    }
  }
}

let shared: CharactersView | null = null

export function useCharacters(): CharactersView {
  if (!shared) shared = createCharacters()
  return shared
}

export function resetCharactersForTest(): void {
  shared = null
}
