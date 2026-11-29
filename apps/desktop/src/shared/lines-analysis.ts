/**
 * AI 剧情分析批处理（P3-T05）的契约与纯逻辑
 *
 * 四件事：
 *   1. **范围**：按季 / 按集 / 或"全部还没分析的"；
 *   2. **上下文**：每一条都带同集前后各两句 —— 孤立一句问 AI 得不到像样的分析；
 *   3. **消耗预估**：跑批之前先把"大概几条请求、多少 token"摆出来，主人点确认才开跑；
 *   4. **断点续跑**：写回 `lines.analysis` 之后，下一次预览自然跳过已分析的 ——
 *      **不重复花钱**靠的就是这个，不需要额外的任务表。
 *
 * 本文件不碰库、不碰网络，单元自检直接调。
 */

import type { LineSeries } from './lines'

/** 一条上下文里最多带前后各几句 */
export const CONTEXT_AROUND = 2

/** 单次批处理最多跑多少条（防手滑跑一整季） */
export const ANALYSIS_BATCH_MAX = 200

/** 失败重试次数（任务书：重试 2 次） */
export const ANALYSIS_RETRIES = 2

/** 粗估：每条请求约 330 token（上下文 + 指令 + 输出），只用于"心里有数"，不是账单 */
export const TOKENS_PER_LINE = 330

/** 分析结果的字数上限（写回库前截断，避免一条占满一屏） */
export const MAX_ANALYSIS_CHARS = 120

/** 批处理范围 */
export interface AnalysisRange {
  series: LineSeries | null
  episodeNo: number | null
}

/** 预览：跑之前看到的数字 */
export interface AnalysisPreview {
  /** 范围内还没分析的条数（真正会处理的） */
  pending: number
  /** 范围内已经有分析的条数 */
  alreadyDone: number
  /** 打开天窗说亮话的几行 */
  lines: string[]
  /** 估算请求次数 */
  estimatedRequests: number
  /** 估算 token（粗估） */
  estimatedTokens: number
  /** 接口配没配好（没配就只能预览，不能开跑） */
  configured: boolean
}

/** 进度（跑起来之后轮询这个） */
export interface AnalysisProgress {
  running: boolean
  /** 本次要处理的总条数 */
  total: number
  done: number
  failed: number
  /** 正在处理的那一句（给界面显示，不要空白转圈） */
  current: string | null
  /** 失败清单（带原因，跑完也不会自动消失） */
  failures: Array<{ lineId: number; text: string; reason: string }>
  /** 是否已结束（正常跑完 / 取消 / 出错停下） */
  finished: boolean
  canceled: boolean
  /** 结束语（给人看） */
  summary: string | null
}

export type AnalysisPreviewResult =
  | { ok: true; preview: AnalysisPreview }
  | { ok: false; error: string }

export type AnalysisStartResult =
  | { ok: true; progress: AnalysisProgress }
  | { ok: false; error: string }

export type AnalysisStatusResult = { ok: true; progress: AnalysisProgress } | { ok: false; error: string }

/** 估算：请求次数就是条数，token 按经验值 */
export function estimateAnalysis(pending: number): { requests: number; tokens: number } {
  const count = Number.isFinite(pending) && pending > 0 ? Math.floor(pending) : 0
  return { requests: count, tokens: count * TOKENS_PER_LINE }
}

/** 预览里那几行说明（界面直接摆出来，不自己拼文案） */
export function describePreview(range: AnalysisRange, pending: number, alreadyDone: number, configured: boolean): string[] {
  const scope =
    range.episodeNo !== null
      ? `${range.series === null ? '' : range.series === 'mygo' ? 'S1 ' : 'S2 '}第 ${range.episodeNo} 集`
      : range.series !== null
        ? `${range.series === 'mygo' ? 'S1' : 'S2'} 全部`
        : '全部台词'
  const estimate = estimateAnalysis(pending)
  const lines = [
    `范围：${scope}`,
    `待分析 ${pending} 条，已有分析 ${alreadyDone} 条（已有的会被跳过，不会重复花钱）`,
    pending === 0 ? '没有需要分析的台词。' : `预计 ${estimate.requests} 次请求，约 ${estimate.tokens} tokens（粗估，实际以对方计费为准）`
  ]
  if (!configured) lines.push('还没配好 AI 接口 —— 现在只能预览，配好之后才能开跑。')
  return lines
}

/**
 * 从一整集的台词里切出"目标那条 + 前后各 N 句"。
 * 越界就少给几句（片头第一条没有"前一句"，这很正常，不补假数据）。
 */
export function sliceContext(
  episodeLines: readonly string[],
  index: number,
  around = CONTEXT_AROUND
): { before: string[]; target: string; after: string[] } {
  if (episodeLines.length === 0) return { before: [], target: '', after: [] }
  const at = Math.max(0, Math.min(episodeLines.length - 1, Math.floor(index)))
  const span = Math.max(0, Math.floor(around))
  return {
    before: episodeLines.slice(Math.max(0, at - span), at),
    target: episodeLines[at],
    after: episodeLines.slice(at + 1, at + 1 + span)
  }
}

/** 分析结果清洗：去掉"分析："之类的前缀、压成一段、截断 */
export function sanitizeAnalysis(text: string): string | null {
  if (typeof text !== 'string') return null
  const cleaned = text
    .replace(/^\s*(分析|剧情分析|解析)\s*[:：]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned === '') return null
  return cleaned.length > MAX_ANALYSIS_CHARS ? `${cleaned.slice(0, MAX_ANALYSIS_CHARS)}……` : cleaned
}

/**
 * 拼提示词。
 * 明确要求"只说这一句在剧情里的作用/情绪，不要复述台词、不要编后续"——
 * 分析的用处是给人看，不是给 AI 自由发挥。
 */
export function buildAnalysisPrompt(input: {
  before: readonly string[]
  target: string
  after: readonly string[]
  characterName: string | null
}): { system: string; user: string } {
  const system =
    '你在给本地台词库做标注。只输出一句中文分析（不超过 60 字），' +
    '说这句话在剧情里的作用或说话人的情绪；不要复述台词原文，不要编造后续剧情，不要加引号或前缀。'
  const speaker = input.characterName === null ? '（说话人未知）' : input.characterName
  const before = input.before.length === 0 ? '（没有上一句）' : input.before.join('\n')
  const after = input.after.length === 0 ? '（没有下一句）' : input.after.join('\n')
  const user = `【前文】\n${before}\n\n【这一句】（说话人：${speaker}）\n${input.target}\n\n【后文】\n${after}`
  return { system, user }
}
