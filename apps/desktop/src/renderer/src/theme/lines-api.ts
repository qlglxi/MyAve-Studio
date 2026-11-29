/**
 * 台词检索 IPC 桥（P3-T02 界面半）
 *
 * 和 theme/custom-theme-api.ts 一个套路：把 preload 暴露的 `window.myave.searchLines` 包成界面认的接口。
 * 界面只会说「按这些条件查一下」——条件里只有关键词、季 / 集 / 角色与翻页两数，
 * 说不出 SQL、表名、文件路径，也说不出"怎么排序"（那些由数据层定死）。
 */
import type { LineSearchRequest, LineSearchResult } from '@shared/lines'
import type { SubtitleImportResult, SubtitlePreviewResult } from '@shared/subtitles'
import type { LineExportRequest, LineExportResult } from '@shared/lines-export'
import type { LineShotFrames, LineShotResult, LineShotState } from '@shared/lines-shot'

/** preload 没加载好时的兜底（理论上不该发生；发生了也不能白屏） */
function unavailable(): { ok: false; error: string } {
  return { ok: false, error: '应用接口没准备好（preload 未加载）' }
}

export interface LinesApi {
  search: (input: LineSearchRequest) => Promise<LineSearchResult>
  /** 打开字幕文件选择器并预读（不写库，只回统计） */
  pickSubtitles: () => Promise<SubtitlePreviewResult>
  /** 确认入库：只递回预读时发的 token，界面拿不到路径 */
  importSubtitles: (token: string) => Promise<SubtitleImportResult>
  /** 把当前筛选的台词导出成 txt / csv（保存对话框在主进程） */
  exportLines: (input: LineExportRequest) => Promise<LineExportResult>
  /** 画面预览：现在能不能看（P3-T03） */
  getShotState: () => Promise<LineShotResult<LineShotState>>
  /** 选帧图目录（目录对话框在主进程，界面递不了路径） */
  pickShotDir: () => Promise<LineShotResult<LineShotState>>
  /** 取某条台词的主帧 + 前后各 2 张 */
  getShotFrames: (lineId: number) => Promise<LineShotResult<LineShotFrames>>
}

export const linesApi: LinesApi = {
  search(input: LineSearchRequest): Promise<LineSearchResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.searchLines(input)
  },

  pickSubtitles(): Promise<SubtitlePreviewResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.pickSubtitleFiles()
  },

  importSubtitles(token: string): Promise<SubtitleImportResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.importSubtitles(token)
  },

  exportLines(input: LineExportRequest): Promise<LineExportResult> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.exportLines(input)
  },

  getShotState(): Promise<LineShotResult<LineShotState>> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.getLineShotState()
  },

  pickShotDir(): Promise<LineShotResult<LineShotState>> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.pickLineShotDir()
  },

  getShotFrames(lineId: number): Promise<LineShotResult<LineShotFrames>> {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.getLineShotFrames(lineId)
  }
}
