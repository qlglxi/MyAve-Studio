/**
 * 数据层 · 剧情浏览（P3-T06）
 *
 * 只做两类事：
 *   1. **读**：一次取出「每集 / 每个角色 / 未标注 / 名场面」四份概览（26 集 + 10 角色，数据量很小）；
 *   2. **写**：补录集标题、标记 / 取消名场面 —— 就这两条，没有别的写口子。
 *
 * 两条红线（P3-T06 forbidden）：
 *   · **未标注的台词绝不并进任何角色**：character_id 为 NULL 的行只出现在 `unlabeledCount` 里，
 *     角色概览一律 `WHERE character_id = ?`，不会用 `speaker LIKE` 之类的猜测去凑数；
 *   · 集标题留空是合法的 —— 空串就是"还没补"，不编一个默认名。
 *
 * 本文件不 import electron：库句柄传进来，所以能在真库探针里跑。
 */
import type { Database } from 'better-sqlite3'
import type { LineSeries } from '../../shared/lines'
import { LANDMARK_MIN_IMPORTANCE, previousSpeaker } from '../../shared/lines-browse'
import type {
  BrowseLine,
  CharacterOverview,
  EpisodeOverview,
  LabeledLine,
  LandmarkLine,
  LinesOverview,
  SpeakerHint
} from '../../shared/lines-browse'

/** 每个视图最多列多少条名场面（界面还要翻页，这里先给一屏够用的量） */
export const LANDMARK_LIMIT = 200

/** 季的排序：mygo 在前（与 listEpisodes 一个口径） */
const SERIES_ORDER = `CASE e.series WHEN 'mygo' THEN 0 WHEN 'avemujica' THEN 1 ELSE 2 END`

/** 每集概览：26 集一条不少（没有台词的集也要出现，lineCount = 0） */
export function readEpisodeOverview(db: Database): EpisodeOverview[] {
  const rows = db
    .prepare(
      `SELECT e.series AS series,
              e.episode_no AS episode_no,
              e.title AS title,
              COUNT(l.id) AS line_count,
              MIN(l.start_ms) AS first_ms,
              MAX(l.start_ms) AS last_ms
         FROM episodes e
         LEFT JOIN lines l ON l.episode_id = e.id
        GROUP BY e.id
        ORDER BY ${SERIES_ORDER}, e.episode_no`
    )
    .all() as Array<{
    series: string
    episode_no: number
    title: string | null
    line_count: number
    first_ms: number | null
    last_ms: number | null
  }>

  return rows.map((row) => ({
    series: row.series as LineSeries,
    episodeNo: Number(row.episode_no),
    title: row.title,
    lineCount: Number(row.line_count),
    firstMs: row.first_ms === null ? null : Number(row.first_ms),
    lastMs: row.last_ms === null ? null : Number(row.last_ms)
  }))
}

/** 每个角色的条数（只按 character_id 数，绝不按名字猜） */
export function readCharacterOverview(db: Database): CharacterOverview[] {
  const rows = db
    .prepare(
      `SELECT c.id AS id,
              c.slug AS slug,
              c.name AS name,
              c.band AS band,
              COUNT(l.id) AS line_count
         FROM characters c
         LEFT JOIN lines l ON l.character_id = c.id
        GROUP BY c.id
        ORDER BY c.is_default DESC, c.id`
    )
    .all() as Array<{ id: number; slug: string; name: string; band: string | null; line_count: number }>

  return rows.map((row) => ({
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    band: row.band,
    lineCount: Number(row.line_count)
  }))
}

/** 未标注的条数（character_id IS NULL） */
export function readUnlabeledCount(db: Database): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM lines WHERE character_id IS NULL').get() as
    | { n: number }
    | undefined
  return Number(row?.n ?? 0)
}

/** 全部台词条数 */
export function readTotalLines(db: Database): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM lines').get() as { n: number } | undefined
  return Number(row?.n ?? 0)
}

/**
 * 未标注里「说话人已查明、但不是十位主角」的分组。
 * 只数 character_id IS NULL 且 speaker 非空的行 —— 已标给角色的台词绝不重复计入。
 */
export function readExtraSpeakers(db: Database): Array<{ speaker: string; lineCount: number }> {
  const rows = db
    .prepare(
      `SELECT speaker AS speaker, COUNT(*) AS n
         FROM lines
        WHERE character_id IS NULL AND speaker IS NOT NULL AND speaker <> ''
        GROUP BY speaker
        ORDER BY n DESC, speaker`
    )
    .all() as Array<{ speaker: string; n: number }>
  return rows.map((row) => ({ speaker: row.speaker, lineCount: Number(row.n) }))
}

/** 未标注里连说话人都没有的条数（character_id 与 speaker 都空）—— 真正的黑箱 */
export function readUnknownCount(db: Database): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM lines
        WHERE character_id IS NULL AND (speaker IS NULL OR speaker = '')`
    )
    .get() as { n: number } | undefined
  return Number(row?.n ?? 0)
}

/** 名场面：importance 达标的那批，按重要度降序、再按季/集/时间轴 */
export function readLandmarks(db: Database, limit = LANDMARK_LIMIT): LandmarkLine[] {
  const rows = db
    .prepare(
      `SELECT l.id AS id,
              l.text AS text,
              l.importance AS importance,
              l.start_ms AS start_ms,
              e.series AS series,
              e.episode_no AS episode_no,
              e.title AS episode_title,
              c.name AS character_name
         FROM lines l
         JOIN episodes e ON e.id = l.episode_id
         LEFT JOIN characters c ON c.id = l.character_id
        WHERE l.importance >= ?
        ORDER BY l.importance DESC, ${SERIES_ORDER}, e.episode_no, l.start_ms, l.id
        LIMIT ?`
    )
    .all(LANDMARK_MIN_IMPORTANCE, Math.max(1, Math.floor(limit))) as Array<{
    id: number
    text: string
    importance: number
    start_ms: number | null
    series: string
    episode_no: number
    episode_title: string | null
    character_name: string | null
  }>

  return rows.map((row) => ({
    id: Number(row.id),
    text: row.text,
    series: row.series as LineSeries,
    episodeNo: Number(row.episode_no),
    startMs: row.start_ms === null ? null : Number(row.start_ms),
    importance: Number(row.importance),
    characterName: row.character_name,
    episodeTitle: row.episode_title
  }))
}

/** 四份概览拼成一份（界面一次取回，切视图不再查库） */
export function readLinesOverview(db: Database, landmarkLimit = LANDMARK_LIMIT): LinesOverview {
  return {
    episodes: readEpisodeOverview(db),
    characters: readCharacterOverview(db),
    unlabeledCount: readUnlabeledCount(db),
    totalLines: readTotalLines(db),
    extraSpeakers: readExtraSpeakers(db),
    unknownCount: readUnknownCount(db),
    landmarks: readLandmarks(db, landmarkLimit)
  }
}

/**
 * 补录集标题。返回 true = 改了，false = 没有这一集（由调用方报错）。
 * `title` 传 null 表示清空（回到"还没补"）。
 */
export function writeEpisodeTitle(
  db: Database,
  series: LineSeries,
  episodeNo: number,
  title: string | null
): boolean {
  const result = db
    .prepare('UPDATE episodes SET title = ? WHERE series = ? AND episode_no = ?')
    .run(title, series, episodeNo)
  return result.changes > 0
}

/**
 * 标记 / 取消名场面（改 importance）。返回 true = 改了，false = 没有这条台词。
 * 只允许 1~5，越界由上层先挡（这里再判一次，绝不写进非法值）。
 */
export function writeLineImportance(db: Database, lineId: number, importance: number): boolean {
  if (!Number.isInteger(importance) || importance < 1 || importance > 5) {
    throw new Error('重要度只能是 1~5 的整数')
  }
  const result = db.prepare('UPDATE lines SET importance = ? WHERE id = ?').run(importance, lineId)
  return result.changes > 0
}

/**
 * 人工标注：把一条台词标给某个角色，或清回未标注（characterId = null）。
 *
 * 三条规矩：
 *   · 角色 id 必须**在库里真的存在**，否则报错 —— 不让 character_id 指向空气；
 *   · 只改这一条的 character_id，别的字段一个不碰（尤其不碰重要度与正文）；
 *   · 返回 true = 改了，false = 没有这条台词。
 */
export function writeLineCharacter(db: Database, lineId: number, characterId: number | null): boolean {
  if (!Number.isInteger(lineId) || lineId < 1) {
    throw new Error('台词 id 不对')
  }
  if (characterId !== null) {
    if (!Number.isInteger(characterId) || characterId < 1) {
      throw new Error('角色 id 不对')
    }
    const exists = db.prepare('SELECT 1 AS ok FROM characters WHERE id = ?').get(characterId) as
      | { ok: number }
      | undefined
    if (!exists) throw new Error('这个角色不存在')
  }
  const result = db.prepare('UPDATE lines SET character_id = ? WHERE id = ?').run(characterId, lineId)
  return result.changes > 0
}

// ---------------------------------------------------------------------------
// P3-T04 的另外两半：轮转提示 + 抽查
// ---------------------------------------------------------------------------

/** 一次最多给多少条提示（一页 20 条，留点余量） */
const HINT_LIMIT = 200

/**
 * 轮转提示：给这批台词各找一个"同集上一条说话的谁"。
 *
 * 三条克制：
 *   · **只在本集里看**，不跨集、不跨季 —— 跨集拼出来的"上一条"没有意义；
 *   · 只认 `character_id IS NOT NULL` 的台词，未标注的不参与推断；
 *   · 只是**候选**：写库必须由人点确认（这一层只读，一个 UPDATE 都没有）。
 */
export function readSpeakerHints(db: Database, lineIds: readonly number[]): SpeakerHint[] {
  const ids = lineIds.filter((id) => Number.isInteger(id) && id > 0).slice(0, HINT_LIMIT)
  if (ids.length === 0) return []

  const placeholders = ids.map(() => '?').join(',')
  const targets = db
    .prepare(`SELECT l.id AS id, l.episode_id AS episodeId, l.start_ms AS startMs FROM lines l WHERE l.id IN (${placeholders})`)
    .all(...ids) as Array<{ id: number; episodeId: number; startMs: number | null }>

  const episodeIds = [...new Set(targets.map((item) => item.episodeId))].filter((id) => Number.isInteger(id))
  if (episodeIds.length === 0) return []
  const episodePlaceholders = episodeIds.map(() => '?').join(',')
  const labeledRows = db
    .prepare(
      `SELECT l.episode_id AS episodeId,
              l.start_ms AS startMs,
              l.character_id AS characterId,
              c.name AS name
         FROM lines l
         JOIN characters c ON c.id = l.character_id
        WHERE l.episode_id IN (${episodePlaceholders})
          AND l.character_id IS NOT NULL
          AND l.start_ms IS NOT NULL`
    )
    .all(...episodeIds) as Array<{ episodeId: number; startMs: number; characterId: number; name: string }>

  const byEpisode = new Map<number, LabeledLine[]>()
  for (const row of labeledRows) {
    const list = byEpisode.get(Number(row.episodeId)) ?? []
    list.push({ startMs: Number(row.startMs), characterId: Number(row.characterId), name: row.name })
    byEpisode.set(Number(row.episodeId), list)
  }

  const hints: SpeakerHint[] = []
  for (const target of targets) {
    if (target.startMs === null) continue
    const labeled = byEpisode.get(Number(target.episodeId)) ?? []
    const previous = previousSpeaker(labeled, Number(target.startMs))
    if (previous) {
      hints.push({ lineId: Number(target.id), characterId: previous.characterId, name: previous.name, basis: 'previous' })
    }
  }
  return hints
}

/**
 * 抽查：随机抽 N 条**已标注**台词供复核。
 * 随机在库侧（ORDER BY RANDOM()），这样每次点都不是同一批。
 */
export function sampleLabeledLines(db: Database, limit: number): BrowseLine[] {
  const rows = db
    .prepare(
      `SELECT l.id AS id,
              l.text AS text,
              e.series AS series,
              e.episode_no AS episode_no,
              l.start_ms AS start_ms,
              c.name AS character_name,
              l.speaker AS speaker,
              l.importance AS importance
         FROM lines l
         JOIN episodes e ON e.id = l.episode_id
         JOIN characters c ON c.id = l.character_id
        WHERE l.character_id IS NOT NULL
        ORDER BY RANDOM()
        LIMIT ?`
    )
    .all(Math.max(1, Math.floor(limit))) as Array<{
    id: number
    text: string
    series: string
    episode_no: number
    start_ms: number | null
    character_name: string
    speaker: string | null
    importance: number
  }>

  return rows.map((row) => ({
    id: Number(row.id),
    text: row.text,
    series: row.series as BrowseLine['series'],
    episodeNo: Number(row.episode_no),
    startMs: row.start_ms === null ? null : Number(row.start_ms),
    characterName: row.character_name,
    speaker: row.speaker,
    importance: Number(row.importance)
  }))
}