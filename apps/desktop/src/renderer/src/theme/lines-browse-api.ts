/**
 * 剧情浏览的 IPC 桥（P3-T06）
 *
 * 和 lines-api.ts 一个套路：只把 preload 暴露的方法包成界面认的接口，
 * 真正的状态机在 composables/useLinesBrowse.ts（可注入假 api 自检）。
 *
 * 界面能表达的只有：拿概览、给某一集起个标题、给某条台词标个重要度、按条件列出某一页台词。
 * 说不出 SQL、说不出表名，也说不出"改哪一列"。
 */
import type {
  CharacterAssignInput,
  CharacterAssignResult,
  EpisodeTitleInput,
  ImportanceInput,
  LinesOverviewMutation,
  LinesOverviewResult,
  LinesPageRequest,
  LinesPageResult
} from '@shared/lines-browse'

function unavailable(): { ok: false; error: string } {
  return { ok: false, error: '应用接口没准备好（preload 未加载）' }
}

export interface LinesBrowseApi {
  overview: () => Promise<LinesOverviewResult>
  setEpisodeTitle: (input: EpisodeTitleInput) => Promise<LinesOverviewMutation>
  setLineImportance: (input: ImportanceInput) => Promise<LinesOverviewMutation>
  listPage: (input: LinesPageRequest) => Promise<LinesPageResult>
  assignCharacter: (input: CharacterAssignInput) => Promise<CharacterAssignResult>
}

export const linesBrowseApi: LinesBrowseApi = {
  overview() {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.getLinesOverview()
  },

  setEpisodeTitle(input) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.setEpisodeTitle(input)
  },

  setLineImportance(input) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.setLineImportance(input)
  },

  listPage(input) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.listLinesPage(input)
  },

  assignCharacter(input) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.assignCharacter(input)
  }
}
