/**
 * IPC · 剧情浏览（P3-T06）
 *
 * 三条 invoke：
 *   lines:overview          -> 四份概览（每集 / 每角色 / 未标注 / 名场面）
 *   lines:set-episode-title -> 补录集标题（空串 = 清空）
 *   lines:set-importance    -> 标记 / 取消名场面（1~5，1 = 取消）
 *
 * 写操作只有这两条，参数全是**结构化的窄字段**（季 / 集号 / 标题 / 台词 id / 重要度），
 * 没有 SQL、没有表名、没有"任意列更新"的口子 —— 想加写口子就得再加一条通道。
 *
 * 每次写成功都**回一份新的概览**：界面不用再单独拉一次，也不会出现"写了但界面还是旧的"。
 */
import { ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import { clampImportance, isLineSeries, sanitizeEpisodeTitle, SAMPLE_DEFAULT, SAMPLE_MAX } from '@shared/lines-browse'
import type {
  LinesOverviewMutation,
  LinesOverviewResult,
  SampleLabeledResult,
  SpeakerHintsResult
} from '@shared/lines-browse'
import {
  readLinesOverview,
  readSpeakerHints,
  sampleLabeledLines,
  writeEpisodeTitle,
  writeLineCharacter,
  writeLineImportance
} from '@main/data/lines-browse'
import { listLines } from '@main/data/lines'
import type { BrowseLine, LinesPageRequest, LinesPageResult } from '@shared/lines-browse'
import type { DbContext } from './db'

/** 浏览分页的大小与上限（浏览不是检索，一屏 50 条够看） */
const PAGE_DEFAULT = 50
const PAGE_MAX = 200

/** 把异常收成"给人看的、不含内部细节"的一句话（与其它几条通道一个规矩） */
function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.length > 240 ? message.slice(0, 240) : message
}

export function registerLinesBrowseHandlers(context: DbContext): () => void {
  ipcMain.handle(IpcChannel.LinesOverview, (): LinesOverviewResult => {
    try {
      if (!context.ok) {
        return { ok: false, error: `剧情浏览现在用不了：数据库没打开（${context.error}）` }
      }
      return { ok: true, overview: readLinesOverview(context.handle.db) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.LinesSetEpisodeTitle, (_event, input: unknown): LinesOverviewMutation => {
    try {
      if (!context.ok) {
        return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      if (!isLineSeries(payload.series)) {
        return { ok: false, error: '季只能是 mygo 或 avemujica' }
      }
      const episodeNo = Number(payload.episodeNo)
      if (!Number.isInteger(episodeNo) || episodeNo < 1 || episodeNo > 99) {
        return { ok: false, error: '集数要是 1~99 的整数' }
      }
      const title = sanitizeEpisodeTitle(payload.title)
      if (title === undefined) {
        return { ok: false, error: '标题必须是文字（不想写就传空串清掉）' }
      }
      const changed = writeEpisodeTitle(context.handle.db, payload.series, episodeNo, title)
      if (!changed) {
        return { ok: false, error: `库里没有 ${payload.series} 第 ${episodeNo} 集` }
      }
      return { ok: true, overview: readLinesOverview(context.handle.db) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.LinesSetImportance, (_event, input: unknown): LinesOverviewMutation => {
    try {
      if (!context.ok) {
        return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const lineId = Number(payload.lineId)
      if (!Number.isInteger(lineId) || lineId < 1) {
        return { ok: false, error: '台词 id 不对' }
      }
      const importance = clampImportance(payload.importance)
      if (importance === null) {
        return { ok: false, error: '重要度只能是 1~5 的整数' }
      }
      const changed = writeLineImportance(context.handle.db, lineId, importance)
      if (!changed) {
        return { ok: false, error: '这条台词不在了（可能被重新导入覆盖了），刷新一下再试' }
      }
      return { ok: true, overview: readLinesOverview(context.handle.db) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.LinesListPage, (_event, input: unknown): LinesPageResult => {
    try {
      if (!context.ok) {
        return { ok: false, error: `剧情浏览现在用不了：数据库没打开（${context.error}）` }
      }
      const payload = input && typeof input === 'object' ? (input as LinesPageRequest) : {}
      const series = isLineSeries(payload.series) ? payload.series : null
      const episodeNoRaw = Number(payload.episodeNo)
      const episodeNo = Number.isInteger(episodeNoRaw) && episodeNoRaw >= 1 && episodeNoRaw <= 99 ? episodeNoRaw : null
      const characterIdRaw = Number(payload.characterId)
      const characterId = Number.isInteger(characterIdRaw) && characterIdRaw >= 1 ? characterIdRaw : null
      const limitRaw = Number(payload.limit)
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(Math.floor(limitRaw), PAGE_MAX)) : PAGE_DEFAULT
      const offsetRaw = Number(payload.offset)
      const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0

      // 「未标注」那一组：条件交给数据层（character_id IS NULL），不在内存里按名字过滤
      const onlyUnlabeled = payload.onlyUnlabeled === true
      const listed = listLines(context.handle.db, {
        series,
        episodeNo,
        characterId: onlyUnlabeled ? null : characterId,
        onlyUnlabeled,
        limit,
        offset
      })
      const items: BrowseLine[] = listed.items.map((item) => ({
        id: item.id,
        text: item.text,
        series: (item.series ?? 'mygo') as BrowseLine['series'],
        episodeNo: item.episodeNo ?? 0,
        startMs: item.startMs,
        characterName: item.characterName,
        speaker: item.speaker,
        importance: item.importance ?? 1
      }))
      return { ok: true, items, total: listed.total, offset }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.LinesAssignCharacter, (_event, input: unknown): LinesOverviewMutation => {
    try {
      if (!context.ok) {
        return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const lineId = Number(payload.lineId)
      if (!Number.isInteger(lineId) || lineId < 1) {
        return { ok: false, error: '台词 id 不对' }
      }
      // null = 清回未标注；其它值必须是正整数（角色在不在由数据层再查一次）
      let characterId: number | null = null
      if (payload.characterId !== null && payload.characterId !== undefined) {
        const parsed = Number(payload.characterId)
        if (!Number.isInteger(parsed) || parsed < 1) {
          return { ok: false, error: '角色 id 不对' }
        }
        characterId = parsed
      }
      const changed = writeLineCharacter(context.handle.db, lineId, characterId)
      if (!changed) {
        return { ok: false, error: '这条台词不在了（可能被重新导入覆盖了），刷新一下再试' }
      }
      return { ok: true, overview: readLinesOverview(context.handle.db) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  /*
   * 轮转提示（P3-T04 step 2）：只读，回一批候选。
   * **不写库**：任务书要求"提示只是候选，必须由人确认"，所以这条通道连 UPDATE 都不 import。
   */
  ipcMain.handle(IpcChannel.LinesSpeakerHints, (_event, input: unknown): SpeakerHintsResult => {
    try {
      if (!context.ok) return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const rawIds = Array.isArray(payload.lineIds) ? payload.lineIds : []
      const lineIds = rawIds.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value >= 1)
      return { ok: true, hints: readSpeakerHints(context.handle.db, lineIds) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  /*
   * 抽查（P3-T04 step 3）：随机抽已标注的台词供复核；改回仍走 lines:assign-character。
   */
  ipcMain.handle(IpcChannel.LinesSampleLabeled, (_event, input: unknown): SampleLabeledResult => {
    try {
      if (!context.ok) return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const raw = Number(payload.limit)
      const requested = Number.isFinite(raw) && raw >= 1 ? Math.min(Math.floor(raw), SAMPLE_MAX) : SAMPLE_DEFAULT
      return { ok: true, items: sampleLabeledLines(context.handle.db, requested), requested }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.LinesSampleLabeled)
    ipcMain.removeHandler(IpcChannel.LinesSpeakerHints)
    ipcMain.removeHandler(IpcChannel.LinesAssignCharacter)
    ipcMain.removeHandler(IpcChannel.LinesListPage)
    ipcMain.removeHandler(IpcChannel.LinesOverview)
    ipcMain.removeHandler(IpcChannel.LinesSetEpisodeTitle)
    ipcMain.removeHandler(IpcChannel.LinesSetImportance)
  }
}
