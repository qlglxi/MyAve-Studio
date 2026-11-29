/**
 * 数据层 · 语义化查询（P2-T02）
 *
 * 规矩：**这里只有有名有姓的查询函数**，没有 `runSql(sql)` / `query(sql)` 这种东西。
 * 渲染层要什么，就得在这层新加一个函数 + 在 ipc 层注册一个通道。
 * 本层不认识 UI，也不认识 Electron。
 */
import type { Database as DatabaseType } from 'better-sqlite3'
import type { CharacterSummary, EpisodeSummary } from '@shared/types'

/** characters 表的原始行（snake_case，SQLite 原样）。 */
interface CharacterRow {
  id: number
  slug: string
  name: string
  name_en: string | null
  band: string | null
  color: string | null
  avatar: string | null
  temperature: number
  is_default: number
  is_enabled: number
}

/** episodes 表的原始行。 */
interface EpisodeRow {
  id: number
  series: string
  episode_no: number
  title: string | null
  air_date: string | null
}

/** 列清单写死在 SQL 里（不用 SELECT *），这样加列不会悄悄改变 IPC 契约。 */
const CHARACTER_COLUMNS =
  'id, slug, name, name_en, band, color, avatar, temperature, is_default, is_enabled'

const EPISODE_COLUMNS = 'id, series, episode_no, title, air_date'

/**
 * 角色列表：10 名默认角色在前，其余按 id 升序；禁用角色也返回（由界面决定怎么显示）。
 * 注意：**不查 persona / greeting / example_dialogue** —— 长文本留给后续任务的专门通道，
 * 免得每次刷新列表都拖着几十 KB 人设卡过 IPC。
 */
export function listCharacters(db: DatabaseType): CharacterSummary[] {
  const rows = db
    .prepare(
      `SELECT ${CHARACTER_COLUMNS} FROM characters ORDER BY is_default DESC, band, id`
    )
    .all() as CharacterRow[]
  return rows.map((r) => ({
    id: Number(r.id),
    slug: r.slug,
    name: r.name,
    nameEn: r.name_en,
    band: r.band,
    color: r.color,
    avatar: r.avatar,
    temperature: Number(r.temperature),
    isDefault: r.is_default === 1,
    isEnabled: r.is_enabled === 1
  }))
}

/** 剧集列表：先 mygo 后 avemujica（季名字典序正好是 avemujica < mygo，所以显式排序），季内按集号。 */
export function listEpisodes(db: DatabaseType): EpisodeSummary[] {
  const rows = db
    .prepare(
      `SELECT ${EPISODE_COLUMNS} FROM episodes
        ORDER BY CASE series WHEN 'mygo' THEN 0 WHEN 'avemujica' THEN 1 ELSE 2 END, episode_no`
    )
    .all() as EpisodeRow[]
  return rows.map((r) => ({
    id: Number(r.id),
    series: r.series,
    episodeNo: Number(r.episode_no),
    title: r.title,
    airDate: r.air_date
  }))
}

/** 角色总数（冒烟与调试用，不跨 IPC）。 */
export function countCharacters(db: DatabaseType): number {
  const row = db.prepare('SELECT count(*) AS n FROM characters').get() as { n: number }
  return Number(row.n)
}

/** 剧集总数（冒烟与调试用，不跨 IPC）。 */
export function countEpisodes(db: DatabaseType): number {
  const row = db.prepare('SELECT count(*) AS n FROM episodes').get() as { n: number }
  return Number(row.n)
}
