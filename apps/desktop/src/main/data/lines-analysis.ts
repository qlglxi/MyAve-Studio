/**
 * 数据层 · AI 剧情分析批处理（P3-T05）
 *
 * 只做四件事：数待分析、列待分析、取一整集的上下文、把分析写回。
 * **断点续跑天然成立**：`analysis IS NULL` 就是"还没分析"，
 * 写回之后下一次预览自然少一条 —— 不需要额外的任务表，也就不会出现"任务表说没跑完但其实已经写了"的错位。
 *
 * 本文件不 import electron。
 */
import type { Database } from 'better-sqlite3'
import type { AnalysisRange } from '@shared/lines-analysis'

export interface AnalysisTarget {
  id: number
  text: string
  characterName: string | null
  episodeId: number
  startMs: number | null
}

/** 范围 → WHERE 片段（**只有季/集两个枚举值**，不是拼用户输入） */
function rangeFilter(range: AnalysisRange): { sql: string; params: unknown[] } {
  const parts: string[] = []
  const params: unknown[] = []
  if (range.series !== null) {
    parts.push('e.series = ?')
    params.push(range.series)
  }
  if (range.episodeNo !== null) {
    parts.push('e.episode_no = ?')
    params.push(range.episodeNo)
  }
  return { sql: parts.length > 0 ? ` AND ${parts.join(' AND ')}` : '', params }
}

/** 范围内还没分析的条数 */
export function countUnanalyzed(db: Database, range: AnalysisRange): number {
  const filter = rangeFilter(range)
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n
         FROM lines l
         JOIN episodes e ON e.id = l.episode_id
        WHERE l.analysis IS NULL${filter.sql}`
    )
    .get(...filter.params) as { n: number } | undefined
  return Number(row?.n ?? 0)
}

/** 范围内已经有分析的条数（预览里要如实报"跳过了多少"） */
export function countAnalyzed(db: Database, range: AnalysisRange): number {
  const filter = rangeFilter(range)
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n
         FROM lines l
         JOIN episodes e ON e.id = l.episode_id
        WHERE l.analysis IS NOT NULL${filter.sql}`
    )
    .get(...filter.params) as { n: number } | undefined
  return Number(row?.n ?? 0)
}

/**
 * 列待分析的台词（按季/集/时间轴排，保证同一次跑的上下文是连续的）。
 * `limit` 在 SQL 层就卡住 —— 不会先查一万条再在内存里截断。
 */
export function listUnanalyzed(db: Database, range: AnalysisRange, limit: number): AnalysisTarget[] {
  const filter = rangeFilter(range)
  const rows = db
    .prepare(
      `SELECT l.id AS id,
              l.text AS text,
              l.episode_id AS episode_id,
              l.start_ms AS start_ms,
              c.name AS character_name
         FROM lines l
         JOIN episodes e ON e.id = l.episode_id
         LEFT JOIN characters c ON c.id = l.character_id
        WHERE l.analysis IS NULL${filter.sql}
        ORDER BY e.series, e.episode_no, l.start_ms, l.id
        LIMIT ?`
    )
    .all(...filter.params, Math.max(1, Math.floor(limit))) as Array<{
    id: number
    text: string
    episode_id: number
    start_ms: number | null
    character_name: string | null
  }>

  return rows.map((row) => ({
    id: Number(row.id),
    text: row.text,
    characterName: row.character_name,
    episodeId: Number(row.episode_id),
    startMs: row.start_ms === null ? null : Number(row.start_ms)
  }))
}

/** 一整集的台词（按时间轴）—— 上下文从这一份里切，不额外查库 */
export function listEpisodeTexts(db: Database, episodeId: number): string[] {
  const rows = db
    .prepare('SELECT text FROM lines WHERE episode_id = ? ORDER BY start_ms, id')
    .all(episodeId) as Array<{ text: string }>
  return rows.map((row) => row.text)
}

/** 写回一条分析；返回 false = 这条台词不在了 */
export function writeAnalysis(db: Database, lineId: number, analysis: string): boolean {
  const result = db.prepare('UPDATE lines SET analysis = ? WHERE id = ?').run(analysis, lineId)
  return result.changes > 0
}
