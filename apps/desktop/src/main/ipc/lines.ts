/**
 * IPC · 台词通道（P3-T01 字幕导入 + P3-T02 台词检索）
 *
 * 三条 invoke，全部语义化：
 *   lines:search             -> LineSearchResult      按「关键词 + 季 / 集 / 角色 + 翻页」查台词
 *   lines:pick-subtitles     -> SubtitlePreviewResult 打开文件选择器 → 解析 → **只给统计，不写库**
 *   lines:import-subtitles   -> SubtitleImportResult  拿着预读时发的 token **确认入库**
 *
 * 为什么导入要拆成两步（而不是"选完文件直接写库"）：
 *   任务书 P3-T01 step 3 明确要求"导入前先给按样式名的统计表，让用户核对过滤规则有没有误伤"，
 *   forbidden 里也写了"不要跳过样式统计直接入库"。所以先预读、由主人确认，再写。
 *
 * 为什么确认时递回的是 token 而不是文件路径：
 *   渲染层一旦能传路径，就等于拿到了"让主进程读任意文件"的能力 —— P2-T02 定下的白名单边界就破了。
 *   路径只留在主进程内存里（10 分钟过期），渲染层从头到尾只见文件名。
 *
 * 其它边界照抄 db.ts / backgrounds.ts / ai.ts：
 *   · 参数只有结构化条件；**没有 SQL、没有表名、没有排序表达式**；
 *   · 库还没开起来时如实回报「库未就绪」，主进程不崩；
 *   · 图形字幕（PGS / VobSub）明确报「要 OCR，暂不支持」，绝不静默产出空库。
 */
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { readFileSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { IpcChannel } from '@shared/ipc-channels'
import { validateLineSearchRequest } from '@shared/lines'
import type { LineSearchResult } from '@shared/lines'
import type {
  SubtitleFilePreview,
  SubtitleImportReport,
  SubtitleImportResult,
  SubtitlePreview,
  SubtitlePreviewResult
} from '@shared/subtitles'
import { SUBTITLE_TEXT_EXTENSIONS, SUBTITLE_UNSUPPORTED_EXTENSIONS } from '@shared/subtitles'
import { searchLines } from '@main/data'
import { importSubtitleCues, type SubtitleImportFile } from '@main/data/lines-import'
import { parseSubtitle } from '@main/subtitles/parse'
import { describeSource, guessEpisode } from '@main/subtitles/episode'
import type { DbContext } from './db'

/** 把异常收成"给人看的、不含内部细节"的一句话（与其它几条通道一个规矩） */
function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.length > 240 ? message.slice(0, 240) : message
}

/** 预读结果的有效期：10 分钟没确认就作废（避免内存里长期挂着别人的文件） */
const PENDING_TTL_MS = 10 * 60 * 1000
/** 一次最多选多少个文件（防止一口气选几千份把主进程读死） */
const MAX_FILES = 300
/** 单个字幕文件大小上限：正常的 ASS 也就几百 KB，超过 8MB 基本选错了 */
const MAX_FILE_BYTES = 8 * 1024 * 1024

interface PendingPreview {
  at: number
  files: SubtitleImportFile[]
  warnings: string[]
}

/** token → 待确认的预读结果。**只在主进程里**，渲染层拿不到路径 */
const pending = new Map<string, PendingPreview>()

function purgePending(): void {
  const now = Date.now()
  for (const [token, entry] of pending) {
    if (now - entry.at > PENDING_TTL_MS) pending.delete(token)
  }
}

/** 选文件：只让挑文本字幕；图形字幕单独报（用"所有文件"也能选到，所以还要按扩展名再判一次） */
async function pickFiles(): Promise<string[] | null> {
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const options = {
    title: '选择字幕文件（可多选）',
    buttonLabel: '读一下',
    properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
    filters: [
      { name: '文本字幕（ASS / SSA / SRT）', extensions: ['ass', 'ssa', 'srt'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  }
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths.slice(0, MAX_FILES)
}

/** 读一份文件 → 预读结果（含"这一份能不能导"的判断） */
function previewOne(filePath: string): { preview: SubtitleFilePreview; importable: SubtitleImportFile | null } {
  const name = basename(filePath)
  const ext = extname(filePath).toLowerCase()
  const base: SubtitleFilePreview = {
    name,
    format: 'unknown',
    encoding: '',
    series: null,
    episodeNo: null,
    cueCount: 0,
    dropped: { byStyle: 0, sign: 0, empty: 0, comment: 0 },
    stats: [],
    warnings: [],
    error: null
  }

  const unsupported = SUBTITLE_UNSUPPORTED_EXTENSIONS[ext]
  if (unsupported) {
    return { preview: { ...base, error: unsupported }, importable: null }
  }
  if (!(SUBTITLE_TEXT_EXTENSIONS as readonly string[]).includes(ext)) {
    return {
      preview: { ...base, error: `不认识的扩展名「${ext || '(没有扩展名)'}」，只支持 .ass / .ssa / .srt` },
      importable: null
    }
  }

  try {
    const size = statSync(filePath).size
    if (size > MAX_FILE_BYTES) {
      return {
        preview: { ...base, error: `文件 ${Math.round(size / 1024 / 1024)} MB，超过 8 MB 上限，恐怕不是字幕文件` },
        importable: null
      }
    }
    const parsed = parseSubtitle({ fileName: name, buffer: readFileSync(filePath) })
    const guess = guessEpisode(filePath)
    const warnings = [...parsed.warnings]
    if (guess.basis.length > 0) warnings.push(`季 / 集是从文件名推断的：${guess.basis.join('；')}`)

    const preview: SubtitleFilePreview = {
      name,
      format: parsed.format,
      encoding: parsed.encoding,
      series: guess.series,
      episodeNo: guess.episodeNo,
      cueCount: parsed.cues.length,
      dropped: parsed.dropped,
      stats: parsed.stats,
      warnings,
      error: guess.problems.length > 0 ? guess.problems.join('；') : parsed.format === 'unknown' ? '格式认不出' : null
    }

    const importable: SubtitleImportFile | null =
      preview.error === null && guess.series !== null && guess.episodeNo !== null && parsed.cues.length > 0
        ? {
            fileName: `${describeSource(filePath)}`,
            series: guess.series,
            episodeNo: guess.episodeNo,
            cues: parsed.cues
          }
        : null

    return { preview, importable }
  } catch (err: unknown) {
    return { preview: { ...base, error: `读不出来：${describe(err)}` }, importable: null }
  }
}

/** 注册台词相关通道；返回反注册函数。 */
export function registerLineHandlers(context: DbContext): () => void {
  ipcMain.handle(IpcChannel.LinesSearch, (_event, input: unknown): LineSearchResult => {
    try {
      if (!context.ok) {
        return { ok: false, error: `台词检索现在用不了：数据库没打开（${context.error}）` }
      }

      const checked = validateLineSearchRequest(input)
      if (!checked.ok) return { ok: false, error: checked.error }
      const request = checked.value

      const result = searchLines(context.handle.db, request.query, {
        series: request.series,
        episodeNo: request.episodeNo,
        characterId: request.characterId,
        limit: request.limit,
        offset: request.offset
      })
      return { ok: true, result }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.LinesPickSubtitles, async (): Promise<SubtitlePreviewResult> => {
    try {
      if (!context.ok) {
        return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      }
      const files = await pickFiles()
      if (!files) return { ok: false, error: '没有选择文件（已取消）' }

      purgePending()
      const previews: SubtitleFilePreview[] = []
      const importable: SubtitleImportFile[] = []
      const warnings: string[] = []
      for (const filePath of files) {
        const one = previewOne(filePath)
        previews.push(one.preview)
        if (one.importable) importable.push(one.importable)
        else if (one.preview.error) warnings.push(`「${one.preview.name}」不会导入：${one.preview.error}`)
      }

      const totalCues = importable.reduce((sum, file) => sum + file.cues.length, 0)
      if (importable.length === 0) {
        // 一条都导不了：不写库、也不假装成功（forbidden：不要静默导入空库）
        return {
          ok: true,
          preview: { token: '', files: previews, totalCues: 0, warnings: [...warnings, '没有任何一份可以导入'] }
        }
      }

      const token = randomUUID()
      pending.set(token, { at: Date.now(), files: importable, warnings })
      const preview: SubtitlePreview = { token, files: previews, totalCues, warnings }
      return { ok: true, preview }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.LinesImportSubtitles, (_event, token: unknown): SubtitleImportResult => {
    try {
      if (!context.ok) {
        return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      }
      if (typeof token !== 'string' || token.trim() === '') {
        return { ok: false, error: '先选一次字幕文件，再确认导入' }
      }
      purgePending()
      const entry = pending.get(token)
      if (!entry) {
        return { ok: false, error: '这次预读已经过期（或已经导入过了），请重新选择文件' }
      }
      pending.delete(token)

      const started = Date.now()
      const outcome = importSubtitleCues(context.handle.db, entry.files)
      const report: SubtitleImportReport = {
        inserted: outcome.inserted,
        updated: outcome.updated,
        skippedFiles: outcome.skippedFiles,
        byEpisode: outcome.byEpisode,
        warnings: [...entry.warnings, ...outcome.warnings],
        elapsedMs: Date.now() - started
      }
      return { ok: true, report }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.LinesSearch)
    ipcMain.removeHandler(IpcChannel.LinesPickSubtitles)
    ipcMain.removeHandler(IpcChannel.LinesImportSubtitles)
    pending.clear()
  }
}
