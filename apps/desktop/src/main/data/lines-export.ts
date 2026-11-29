/**
 * 数据层 · 导出取数（P3-T07）
 *
 * 一件事：按**当前筛选**把台词取全（不是只取当前这一页，也不是取全库）。
 *
 * 为什么不在渲染层直接拿界面上的那 20 条导出：
 *   「导出跟随筛选」的意思是"筛选出来有多少导多少"，而界面每页只显示 20 条 ——
 *   拿界面那 20 条导出会让人以为丢了一大半。所以这里用同一套条件翻页取，直到取满上限。
 *
 * 两种取数方式（都只读、都有分页）：
 *   · 有关键词 → 走检索层 searchLines（FTS5 主路径 + 短词降级，与界面完全同一套规则）；
 *   · 没有关键词 → 走 listLines（按季 / 集 / 角色列出来）。
 *     不能拿「空关键词的检索」顶替：检索层对空查询**刻意返回空**，不查全表。
 *
 * 上限是硬的（默认 5000 条）：导出不是备份，几十万行拿去 Excel 打不开；
 * 到上限时**如实告诉界面**（truncated），由界面写进抬头和提示里。
 *
 * 本文件不 import electron：库句柄传进来，逻辑能在真库探针里跑。
 */
import type { Database } from 'better-sqlite3'
import type { LineSearchRequest } from '../../shared/lines'
import type { LineSearchItem } from './lines'
import { listLines, searchLines } from './lines'
import type { ExportRow } from '../../shared/lines-export'

/** 一次翻页取多少（与检索层 MAX_LIMIT 对齐） */
const PAGE_SIZE = 200

/** 导出上限 */
export const EXPORT_MAX_ROWS = 5000

export interface CollectResult {
  rows: ExportRow[]
  /** 是否撞到上限（说明后面还有没导出的） */
  truncated: boolean
  /** 命中总数（关键词走检索层时可能是封顶值，界面照实说） */
  total: number
  totalCapped: boolean
}

/** 把检索结果的一行映射成导出用的行 */
export function toExportRow(item: LineSearchItem): ExportRow {
  return {
    series: (item.series ?? 'mygo') as ExportRow['series'],
    episodeNo: item.episodeNo,
    episodeTitle: item.episodeTitle,
    startMs: item.startMs,
    endMs: item.endMs,
    character: item.characterName,
    speaker: item.speaker,
    kind: item.kind,
    text: item.text
  }
}

/**
 * 按筛选翻页取全。`limit` 只用于自检（生产固定 EXPORT_MAX_ROWS）。
 */
export function collectExportRows(
  db: Database,
  request: Omit<LineSearchRequest, 'limit' | 'offset'>,
  limit = EXPORT_MAX_ROWS
): CollectResult {
  const rows: ExportRow[] = []
  const query = (request.query ?? '').trim()
  const filters = {
    series: request.series ?? null,
    episodeNo: request.episodeNo ?? null,
    characterId: request.characterId ?? null
  }

  let offset = 0
  let total = 0
  let totalCapped = false

  while (rows.length < limit) {
    const page: { items: LineSearchItem[]; total: number; totalCapped: boolean } =
      query === ''
        ? (() => {
            const listed = listLines(db, { ...filters, limit: PAGE_SIZE, offset })
            return { items: listed.items, total: listed.total, totalCapped: false }
          })()
        : searchLines(db, query, { ...filters, limit: PAGE_SIZE, offset })

    if (offset === 0) {
      total = page.total
      totalCapped = page.totalCapped
    }
    if (page.items.length === 0) break

    for (const item of page.items) {
      if (rows.length >= limit) break
      rows.push(toExportRow(item))
    }
    offset += page.items.length
    // 这一页没取满 = 后面没有了
    if (page.items.length < PAGE_SIZE) break
  }

  // truncated 的诚实判据是「真还有没导出来的」，不是「取满了 limit」：
  // 总数刚好等于上限时后面什么都没有，不能再对主人说"已达上限"。
  // 检索层的 total 可能是封顶值（totalCapped）—— 封顶就说明一定还有更多。
  const moreExist = totalCapped || total > rows.length
  return { rows, truncated: rows.length >= limit && moreExist, total, totalCapped }
}
