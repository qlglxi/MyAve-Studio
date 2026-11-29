/**
 * 数据层 · 台词检索（P3-T02 的数据半）
 *
 * 语义**照 `db/search.py` 搬**（Python 侧是真相源，两边必须一致；改规则要同时改两处）：
 *
 *   1. 查询按空白切词；FTS5 的 trigram 分词器**只认 ≥3 字符**，
 *      所以只要有一个词短于 3 字符就整体降级 LIKE 子串匹配 —— 否则中文两字词
 *      （「春日」）会静默返回 0 条（mygo 踩过这个坑，绝不重演）；
 *   2. FTS 语法出错（用户乱打符号等）也要回退 LIKE，并把原因带出去，**不假装没事**；
 *   3. 命中总数默认**有上限统计**（count_cap，默认 1000）：只数到够翻页就停；
 *      大命中集上精确 count(*) 会把一次查询拖到 200ms 以上。要精确值显式传 exactCount；
 *   4. 默认**不在 SQL 里全局排序**（bm25 要对全部命中算分，同样会炸）：
 *      取回一页后在内存里按 季 / 集 / 时间轴 排序；要相关度排序显式传 orderByRelevance；
 *   5. 每条结果带 `spans`（命中区间，供界面高亮）与 `snippet`（片段）。
 *
 * 本层是**只读**的：不写库、不建索引、不改任何数据。
 */
import type { Database as DatabaseType } from 'better-sqlite3'

/** FTS5 trigram 的下限：短于这个长度就必须降级（两字中文词的坑） */
export const MIN_FTS_LEN = 3

export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 200
export const DEFAULT_COUNT_CAP = 1000

/** 检索模式：fts = 走全文索引；like = 降级子串匹配；empty = 空查询 */
export type SearchMode = 'fts' | 'like' | 'empty'

export interface LineSearchItem {
  id: number
  extId: string | null
  startMs: number | null
  endMs: number | null
  midMs: number | null
  durationMs: number | null
  shot: string | null
  text: string
  alt: string | null
  kind: string | null
  speaker: string | null
  series: string | null
  episodeNo: number | null
  episodeTitle: string | null
  characterSlug: string | null
  characterName: string | null
  /** 命中区间 [[start, end], ...]（已合并重叠），界面按它高亮 */
  spans: Array<[number, number]>
  /** alt 字段上的命中区间 */
  altSpans: Array<[number, number]>
  /** 展示用片段（命中词前后各留一段，两端按需加省略号） */
  snippet: string
  /** 相关度（bm25）取负；不排序时恒为 0 */
  score: number
  /** 重要度 1~5（只有 listLines 会填；检索结果不带这个字段，省一次 join） */
  importance?: number
}

export interface LineSearchResult {
  query: string
  mode: SearchMode
  /** 命中总数（默认是"数到上限就停"的值，配合 totalCapped 看） */
  total: number
  /** true = 上面那个 total 是封顶值，不是精确值（界面必须如实标注） */
  totalCapped: boolean
  elapsedMs: number
  /** 非 null 表示"降级过"或"FTS 出错后回退"，原因写在这里，绝不静默吞掉 */
  warning: string | null
  items: LineSearchItem[]
}

export interface LineSearchOptions {
  series?: string | null
  episodeNo?: number | null
  characterId?: number | null
  limit?: number
  offset?: number
  exactCount?: boolean
  countCap?: number
  orderByRelevance?: boolean
}

/** 基底列与连接（与 Python 侧逐字对齐） */
const BASE_COLUMNS = `
  l.id, l.ext_id, l.start_ms, l.end_ms, l.mid_ms, l.duration_ms, l.shot,
  l.text, l.alt, l.kind, l.speaker,
  e.series, e.episode_no, e.title AS episode_title,
  c.slug AS character_slug, c.name AS character_name
`

const BASE_JOINS = `
  JOIN episodes e ON e.id = l.episode_id
  LEFT JOIN characters c ON c.id = l.character_id
`

/** 按空白切词，去掉**全部**首尾引号（与 Python 的 `str.strip('"')` 语义一致；全角空格也算分隔符） */
export function splitTerms(query: string): string[] {
  const raw = (query ?? '').replace(/\u3000/g, ' ').trim()
  return raw
    .split(/\s+/)
    .map((term) => term.trim().replace(/^["']+|["']+$/g, ''))
    .filter((term) => term !== '')
}

/** 每个词各自加双引号 → 短语匹配，词之间隐含 AND；双引号转义，用户乱打符号也不会炸语法 */
export function ftsExpression(terms: string[]): string {
  return terms.map((term) => '"' + term.replace(/"/g, '""') + '"').join(' ')
}

/** LIKE 模式：包 % 并转义 % _ 与反斜杠（否则用户打 % 会匹配全表） */
export function likePattern(term: string): string {
  const escaped = term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')
  return `%${escaped}%`
}

/** 在正文里找出所有命中区间（大小写不敏感），合并重叠，供界面高亮 */
export function findSpans(text: string, terms: string[]): Array<[number, number]> {
  if (!text) return []
  const low = text.toLowerCase()
  const spans: Array<[number, number]> = []
  for (const term of terms) {
    const needle = term.toLowerCase()
    if (needle === '') continue
    let index = low.indexOf(needle)
    while (index >= 0) {
      spans.push([index, index + needle.length])
      index = low.indexOf(needle, index + needle.length)
    }
  }
  if (spans.length === 0) return []
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: Array<[number, number]> = [spans[0]]
  for (const [start, end] of spans.slice(1)) {
    const last = merged[merged.length - 1]
    if (start <= last[1]) {
      last[1] = Math.max(last[1], end)
    } else {
      merged.push([start, end])
    }
  }
  return merged
}

/** 展示片段：命中词前后各留 width 个字符，两端按需加省略号，换行抹平 */
export function snippet(text: string, spans: Array<[number, number]>, width = 30): string {
  if (!text) return ''
  if (spans.length === 0) {
    return text.slice(0, width * 2) + (text.length > width * 2 ? '…' : '')
  }
  const [start, end] = spans[0]
  const from = Math.max(0, start - width)
  const to = Math.min(text.length, end + width)
  return (
    (from > 0 ? '…' : '') + text.slice(from, to).replace(/\n/g, ' ') + (to < text.length ? '…' : '')
  )
}

function filtersFor(options: LineSearchOptions): { sql: string; params: unknown[] } {
  let sql = ''
  const params: unknown[] = []
  if (options.series) {
    sql += ' AND e.series = ?'
    params.push(options.series)
  }
  if (options.episodeNo !== null && options.episodeNo !== undefined) {
    sql += ' AND e.episode_no = ?'
    params.push(options.episodeNo)
  }
  if (options.characterId !== null && options.characterId !== undefined) {
    sql += ' AND l.character_id = ?'
    params.push(options.characterId)
  }
  return { sql, params }
}

function clampLimit(limit: number | undefined): number {
  const value = Math.floor(Number(limit ?? DEFAULT_LIMIT))
  if (!Number.isFinite(value)) return DEFAULT_LIMIT
  return Math.max(1, Math.min(value, MAX_LIMIT))
}

function clampOffset(offset: number | undefined): number {
  const value = Math.floor(Number(offset ?? 0))
  if (!Number.isFinite(value) || value < 0) return 0
  return value
}

/** 查台词（只读）。空查询直接返回 empty，不发任何 SQL。 */
export function searchLines(
  db: DatabaseType,
  query: string,
  options: LineSearchOptions = {}
): LineSearchResult {
  const terms = splitTerms(query ?? '')
  const limit = clampLimit(options.limit)
  const offset = clampOffset(options.offset)
  const startedAt = Date.now()

  if (terms.length === 0) {
    return {
      query: query ?? '',
      mode: 'empty',
      total: 0,
      totalCapped: false,
      elapsedMs: 0,
      warning: null,
      items: []
    }
  }

  const countCap = options.exactCount
    ? Number.MAX_SAFE_INTEGER
    : Math.max(1, options.countCap ?? DEFAULT_COUNT_CAP)
  const { sql: filterSql, params: filterParams } = filtersFor(options)
  const shortTerms = terms.filter((term) => term.length < MIN_FTS_LEN)
  let useFts = shortTerms.length === 0
  let warning: string | null = null
  if (!useFts) {
    warning =
      `查询含 ${shortTerms.length} 个短于 ${MIN_FTS_LEN} 字符的词（${shortTerms.join('、')}），` +
      `FTS5 trigram 不支持 → 已降级 LIKE 子串匹配`
  }

  const boundedCount = (countSql: string, params: unknown[]): { total: number; capped: boolean } => {
    const row = db
      .prepare(`SELECT count(*) AS n FROM (${countSql} LIMIT ${countCap})`)
      .get(...params) as { n: number } | undefined
    const total = Number(row?.n ?? 0)
    return { total, capped: !options.exactCount && total >= countCap }
  }

  let rows: Array<Record<string, unknown>> = []
  let total = 0
  let totalCapped = false

  if (useFts) {
    const expression = ftsExpression(terms)
    const order = options.orderByRelevance
      ? 'ORDER BY bm25(lines_fts), e.series, e.episode_no, l.start_ms'
      : ''
    try {
      const counted = boundedCount(
        `SELECT 1 FROM lines_fts
           JOIN lines l ON l.id = lines_fts.rowid
           ${BASE_JOINS}
           WHERE lines_fts MATCH ?${filterSql}`,
        [expression, ...filterParams]
      )
      total = counted.total
      totalCapped = counted.capped
      rows = db
        .prepare(
          `SELECT ${BASE_COLUMNS}, 0.0 AS score FROM lines_fts
             JOIN lines l ON l.id = lines_fts.rowid
             ${BASE_JOINS}
             WHERE lines_fts MATCH ?${filterSql}
             ${order}
             LIMIT ? OFFSET ?`
        )
        .all(expression, ...filterParams, limit, offset) as Array<Record<string, unknown>>
    } catch (err: unknown) {
      // FTS 语法 / 索引异常：回退 LIKE，但把原因带出去，不假装没事
      useFts = false
      warning = `FTS 查询失败已回退 LIKE：${err instanceof Error ? err.message : String(err)}`
      rows = []
      total = 0
      totalCapped = false
    }
  }

  if (!useFts) {
    const where = terms
      .map(() => `(l.text LIKE ? ESCAPE '\\' OR IFNULL(l.alt,'') LIKE ? ESCAPE '\\')`)
      .join(' AND ')
    const likeParams: unknown[] = []
    for (const term of terms) {
      const pattern = likePattern(term)
      likeParams.push(pattern, pattern)
    }
    const counted = boundedCount(
      `SELECT 1 FROM lines l ${BASE_JOINS} WHERE ${where}${filterSql}`,
      [...likeParams, ...filterParams]
    )
    total = counted.total
    totalCapped = counted.capped
    rows = db
      .prepare(
        `SELECT ${BASE_COLUMNS}, 0.0 AS score FROM lines l ${BASE_JOINS}
           WHERE ${where}${filterSql}
           LIMIT ? OFFSET ?`
      )
      .all(...likeParams, ...filterParams, limit, offset) as Array<Record<string, unknown>>
  }

  const items: LineSearchItem[] = rows.map((row) => {
    const text = typeof row.text === 'string' ? row.text : ''
    const alt = typeof row.alt === 'string' ? row.alt : null
    const spans = findSpans(text, terms)
    const altSpans = alt ? findSpans(alt, terms) : []
    return {
      id: Number(row.id),
      extId: (row.ext_id as string | null) ?? null,
      startMs: (row.start_ms as number | null) ?? null,
      endMs: (row.end_ms as number | null) ?? null,
      midMs: (row.mid_ms as number | null) ?? null,
      durationMs: (row.duration_ms as number | null) ?? null,
      shot: (row.shot as string | null) ?? null,
      text,
      alt,
      kind: (row.kind as string | null) ?? null,
      speaker: (row.speaker as string | null) ?? null,
      series: (row.series as string | null) ?? null,
      episodeNo: (row.episode_no as number | null) ?? null,
      episodeTitle: (row.episode_title as string | null) ?? null,
      characterSlug: (row.character_slug as string | null) ?? null,
      characterName: (row.character_name as string | null) ?? null,
      spans,
      altSpans,
      snippet: snippet(text, spans),
      score: Number(row.score ?? 0)
    }
  })

  if (!options.orderByRelevance) {
    items.sort(
      (a, b) =>
        (a.series ?? '').localeCompare(b.series ?? '') ||
        (a.episodeNo ?? 0) - (b.episodeNo ?? 0) ||
        (a.startMs ?? 0) - (b.startMs ?? 0)
    )
  }

  return {
    query: query ?? '',
    mode: useFts ? 'fts' : 'like',
    total,
    totalCapped,
    elapsedMs: Math.round((Date.now() - startedAt) * 100) / 100,
    warning,
    items
  }
}

/** 台词总数（界面显示"库里有多少条"用） */
export function countLines(db: DatabaseType): number {
  const row = db.prepare('SELECT count(*) AS n FROM lines').get() as { n: number } | undefined
  return Number(row?.n ?? 0)
}

/**
 * 按筛选「列出」台词（不带关键词）—— P3-T06 浏览与 P3-T07 导出都要它。
 *
 * 为什么不能拿 searchLines(query='') 顶替：检索层对空查询是**直接返回空**的
 * （那是刻意设计：空关键词去查全表没有意义，也容易被误当成"查全库"）。
 * 但"我要看第 3 集的全部台词"是正当需求，所以单独开一条只读查询：
 * 条件仍然只有季 / 集 / 角色与分页，**没有 SQL、没有排序表达式**；
 * 排序固定为 季 → 集 → 时间轴（与检索结果的默认排序同一口径）。
 */
export interface LineListOptions {
  series?: string | null
  episodeNo?: number | null
  characterId?: number | null
  limit?: number
  offset?: number
  /** true = 只要未标注的（character_id IS NULL）；P3-T06 的「未标注」那一组用 */
  onlyUnlabeled?: boolean
}

export interface LineListResult {
  /** 命中总数（精确值；浏览是按筛选数，不封顶 —— 但一样受 limit 限制返回条数） */
  total: number
  items: LineSearchItem[]
}

export function listLines(db: DatabaseType, options: LineListOptions = {}): LineListResult {
  const limit = clampLimit(options.limit)
  const offset = clampOffset(options.offset)
  const filters = filtersFor({
    series: options.series ?? null,
    episodeNo: options.episodeNo ?? null,
    characterId: options.characterId ?? null
  })
  // 「未标注」是**独立条件**，不是"名字为空"：按 character_id 判断，绝不靠 speaker 猜
  const unlabeledSql = options.onlyUnlabeled === true ? ' AND l.character_id IS NULL' : ''

  const totalRow = db
    .prepare(`SELECT count(*) AS n FROM lines l ${BASE_JOINS} WHERE 1 = 1 ${filters.sql}${unlabeledSql}`)
    .get(...filters.params) as { n: number } | undefined
  const total = Number(totalRow?.n ?? 0)

  const rows = db
    .prepare(
      `SELECT ${BASE_COLUMNS}, l.importance AS importance
       FROM lines l ${BASE_JOINS}
       WHERE 1 = 1 ${filters.sql}${unlabeledSql}
       ORDER BY e.series, e.episode_no, l.start_ms, l.id
       LIMIT ? OFFSET ?`
    )
    .all(...filters.params, limit, offset) as Array<Record<string, unknown>>

  const items: LineSearchItem[] = rows.map((row) => ({
    id: Number(row.id),
    extId: (row.ext_id as string | null) ?? null,
    startMs: (row.start_ms as number | null) ?? null,
    endMs: (row.end_ms as number | null) ?? null,
    midMs: (row.mid_ms as number | null) ?? null,
    durationMs: (row.duration_ms as number | null) ?? null,
    shot: (row.shot as string | null) ?? null,
    text: String(row.text ?? ''),
    alt: (row.alt as string | null) ?? null,
    kind: (row.kind as string | null) ?? null,
    speaker: (row.speaker as string | null) ?? null,
    series: (row.series as string | null) ?? null,
    episodeNo: (row.episode_no as number | null) ?? null,
    episodeTitle: (row.episode_title as string | null) ?? null,
    characterSlug: (row.character_slug as string | null) ?? null,
    characterName: (row.character_name as string | null) ?? null,
    spans: [],
    altSpans: [],
    snippet: '',
    score: 0,
    importance: Number(row.importance ?? 1)
  }))

  return { total, items }
}
/* ------------------------------------------------------------------------- */
/* 画面窗口（P3-T03）：取一条台词前后各 N 条，交给 main/lines/frames.ts 装配 */
/* ------------------------------------------------------------------------- */

/** 一条台词在画面窗口里的样子（比 LineSearchItem 窄：只要看图需要的字段） */
export interface LineNeighborRow {
  id: number
  startMs: number | null
  midMs: number | null
  shot: string | null
  text: string
}

export interface LineNeighbors {
  /** 主帧那条；库里没有就是 null（界面给"这条找不到了"） */
  main: LineNeighborRow | null
  /** 主帧之前的若干条，**时间轴升序**（越靠后越接近主帧） */
  prev: LineNeighborRow[]
  /** 主帧之后的若干条，**时间轴升序**（越靠前越接近主帧） */
  next: LineNeighborRow[]
  series: string | null
  episodeNo: number | null
}

function toNeighborRow(row: Record<string, unknown>): LineNeighborRow {
  return {
    id: Number(row.id),
    startMs: (row.start_ms as number | null) ?? null,
    midMs: (row.mid_ms as number | null) ?? null,
    shot: (row.shot as string | null) ?? null,
    text: String(row.text ?? '')
  }
}

/**
 * 取主帧 + 前后各 `radius` 条（同一集内按时间轴相邻）。
 *
 * 为什么按 (start_ms, id) 排序而不是只按 start_ms：同一毫秒里的重复行（同轨双语拆出来的那种）
 * 靠 id 兜底，否则"前后"会漏行或重复。
 * 主帧没有 start_ms（理论上迁移过来的都有）时不给邻居 —— 不猜。
 */
export function getLineNeighbors(db: DatabaseType, lineId: number, radius = 2): LineNeighbors {
  const safeRadius = Math.max(0, Math.min(20, Math.trunc(radius)))
  const main = db
    .prepare(
      `SELECT l.id, l.episode_id, l.start_ms, l.mid_ms, l.shot, l.text, e.series, e.episode_no
         FROM lines l JOIN episodes e ON e.id = l.episode_id
        WHERE l.id = ?`
    )
    .get(lineId) as Record<string, unknown> | undefined

  if (!main) return { main: null, prev: [], next: [], series: null, episodeNo: null }

  const row = toNeighborRow(main)
  const series = (main.series as string | null) ?? null
  const episodeNo = (main.episode_no as number | null) ?? null
  const episodeId = Number(main.episode_id)
  const startMs = row.startMs

  if (startMs === null || !Number.isFinite(startMs)) {
    return { main: row, prev: [], next: [], series, episodeNo }
  }

  const prevRows = db
    .prepare(
      `SELECT id, start_ms, mid_ms, shot, text FROM lines
        WHERE episode_id = ? AND (start_ms < ? OR (start_ms = ? AND id < ?))
        ORDER BY start_ms DESC, id DESC LIMIT ?`
    )
    .all(episodeId, startMs, startMs, row.id, safeRadius) as Array<Record<string, unknown>>

  const nextRows = db
    .prepare(
      `SELECT id, start_ms, mid_ms, shot, text FROM lines
        WHERE episode_id = ? AND (start_ms > ? OR (start_ms = ? AND id > ?))
        ORDER BY start_ms ASC, id ASC LIMIT ?`
    )
    .all(episodeId, startMs, startMs, row.id, safeRadius) as Array<Record<string, unknown>>

  return {
    main: row,
    prev: prevRows.map(toNeighborRow).reverse(),
    next: nextRows.map(toNeighborRow),
    series,
    episodeNo
  }
}