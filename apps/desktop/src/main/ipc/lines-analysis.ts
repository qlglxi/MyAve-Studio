/**
 * IPC · AI 剧情分析批处理（P3-T05）
 *
 * 四条 invoke：
 *   lines:analysis-preview -> 这个范围里有多少条要分析、跳过多少、大概花多少钱（粗估）
 *   lines:analysis-start   -> 开跑（**界面必须先让主人点确认**）
 *   lines:analysis-status  -> 进度（界面每秒轮询一次）
 *   lines:analysis-cancel  -> 取消（已经写回的不回滚）
 *
 * 边界：
 *   · 渲染层只能给「季 / 集号 / 条数上限」，给不出模型、温度、system prompt；
 *   · 没配接口时 preview 照常给数字但 configured=false，start 直接拒；
 *   · 一次只允许一个批处理在跑（再点 start 会返回当前进度，不会起第二份）。
 */
import { ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import { ANALYSIS_BATCH_MAX, describePreview, estimateAnalysis } from '@shared/lines-analysis'
import type {
  AnalysisPreviewResult,
  AnalysisRange,
  AnalysisStartResult,
  AnalysisStatusResult
} from '@shared/lines-analysis'
import { isLineSeries } from '@shared/lines-browse'
import { countAnalyzed, countUnanalyzed, listEpisodeTexts, listUnanalyzed, writeAnalysis } from '@main/data/lines-analysis'
import { createAnalysisRunner } from '@main/lines/analysis-runner'
import type { AnalysisRunner } from '@main/lines/analysis-runner'
import type { AiService } from '@main/ai/service'
import type { DbContext } from './db'

function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.length > 240 ? message.slice(0, 240) : message
}

/** 输入 → 范围（只认两个枚举，别的当"全部"） */
function parseRange(input: unknown): AnalysisRange {
  const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const series = isLineSeries(payload.series) ? payload.series : null
  const rawEpisode = Number(payload.episodeNo)
  const episodeNo = Number.isInteger(rawEpisode) && rawEpisode >= 1 && rawEpisode <= 99 ? rawEpisode : null
  return { series, episodeNo }
}

export function registerLinesAnalysisHandlers(
  context: DbContext,
  getAi: () => AiService | null
): () => void {
  /** 同一时间只允许一个批处理；它在内存里，重启应用就没了（断点靠 analysis IS NULL） */
  let runner: AnalysisRunner | null = null

  ipcMain.handle(IpcChannel.LinesAnalysisPreview, (_event, input: unknown): AnalysisPreviewResult => {
    try {
      if (!context.ok) return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      const range = parseRange(input)
      const pending = countUnanalyzed(context.handle.db, range)
      const alreadyDone = countAnalyzed(context.handle.db, range)
      const configured = Boolean(getAi()?.currentGateway())
      const estimate = estimateAnalysis(pending)
      return {
        ok: true,
        preview: {
          pending,
          alreadyDone,
          lines: describePreview(range, pending, alreadyDone, configured),
          estimatedRequests: estimate.requests,
          estimatedTokens: estimate.tokens,
          configured
        }
      }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.LinesAnalysisStart, (_event, input: unknown): AnalysisStartResult => {
    try {
      if (!context.ok) return { ok: false, error: `现在用不了：数据库没打开（${context.error}）` }
      if (runner && runner.progress().running) {
        return { ok: true, progress: runner.progress() }
      }
      const gateway = getAi()?.currentGateway() ?? null
      if (!gateway) {
        return {
          ok: false,
          error: '还没配好 AI 接口：到「设置中心」填一份配置并点「用它」，再回来跑批。现在可以先用上面的「预览」看范围。'
        }
      }

      const range = parseRange(input)
      const db = context.handle.db
      const pending = countUnanalyzed(db, range)
      if (pending === 0) return { ok: false, error: '这个范围里没有待分析的台词' }
      const limit = Math.min(pending, ANALYSIS_BATCH_MAX)

      runner = createAnalysisRunner({
        listTargets: (count) => listUnanalyzed(db, range, count),
        episodeTexts: (episodeId) => listEpisodeTexts(db, episodeId),
        saveAnalysis: (lineId, analysis) => writeAnalysis(db, lineId, analysis),
        complete: async (messages) => {
          const current = getAi()?.currentGateway()
          if (!current) return { ok: false, error: '接口在跑批过程中被关掉了' }
          const result = await current.complete({ messages, temperature: 0.3 })
          if (!result.ok) return { ok: false, error: result.error.message.slice(0, 200) }
          return { ok: true, text: result.value.content }
        },
        onProgress: (progress) => {
          process.stdout.write(
            'LINES_ANALYSIS ' +
              JSON.stringify({ done: progress.done, failed: progress.failed, total: progress.total, running: progress.running }) +
              '\n'
          )
        }
      })

      return { ok: true, progress: runner.start(limit) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.LinesAnalysisStatus, (): AnalysisStatusResult => {
    if (!runner) {
      return {
        ok: true,
        progress: {
          running: false,
          total: 0,
          done: 0,
          failed: 0,
          current: null,
          failures: [],
          finished: false,
          canceled: false,
          summary: null
        }
      }
    }
    return { ok: true, progress: runner.progress() }
  })

  ipcMain.handle(IpcChannel.LinesAnalysisCancel, (): AnalysisStatusResult => {
    runner?.cancel()
    return { ok: true, progress: runner?.progress() ?? {
      running: false,
      total: 0,
      done: 0,
      failed: 0,
      current: null,
      failures: [],
      finished: false,
      canceled: false,
      summary: null
    } }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.LinesAnalysisPreview)
    ipcMain.removeHandler(IpcChannel.LinesAnalysisStart)
    ipcMain.removeHandler(IpcChannel.LinesAnalysisStatus)
    ipcMain.removeHandler(IpcChannel.LinesAnalysisCancel)
    runner?.cancel()
    runner = null
  }
}
