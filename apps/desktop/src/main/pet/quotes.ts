/**
 * 桌宠台词抽取（DP-04）
 *
 * 规则（都写死在数据层，桌宠窗口只能"要一句"，不能自己挑）：
 *   1. **只抽这个角色自己的台词**：`WHERE character_id = 该角色`。
 *      红线：灯的词绝不许飘在祥子头上 —— 这里不做任何"按名字模糊匹配"的兜底；
 *   2. **优先抽没播过的**：记住最近播过的 id，抽的时候排除；实在抽不到才允许重复；
 *   3. **没有台词就返回 null**：台词库还空着（主人没跑字幕流水线）时静默，绝不编造；
 *   4. 只读：本文件没有任何写库语句。
 */
import type { Database } from 'better-sqlite3'
import type { QuietHours } from '../../shared/pet-quotes'
import { RECENT_QUOTE_MEMORY } from '../../shared/pet-quotes'
import type { PetQuote } from '../../shared/pet-quotes'
import { readPetSettings } from '../data/pet-settings'

/** 最近播过的台词 id（进程内记忆，重启就清空 —— 只是防连播，不需要落库） */
const recentIds: number[] = []

function remember(lineId: number): void {
  recentIds.push(lineId)
  while (recentIds.length > RECENT_QUOTE_MEMORY) recentIds.shift()
}

/** 自检用：清空"最近播过"的记忆 */
export function resetRecentQuotes(): void {
  recentIds.length = 0
}

/** 自检用：现在记着多少条 */
export function recentQuoteCount(): number {
  return recentIds.length
}

interface QuoteRow {
  id: number
  text: string
  series: string
  episode_no: number
  start_ms: number | null
  character_name: string
}

/**
 * 按角色 slug 抽一条台词。
 * 返回 null 的三种情况（调用方都必须静默，不许编）：
 *   · 没有这个角色；
 *   · 这个角色名下一句台词都没有（台词库还空着 / 还没标注到她）；
 *   · 查询出错（由上层转成 `reason`）。
 */
export function pickQuote(db: Database, characterSlug: string): { quote: PetQuote | null; reason: string | null } {
  const character = db.prepare('SELECT id, name FROM characters WHERE slug = ?').get(characterSlug) as
    | { id: number; name: string }
    | undefined
  if (!character) {
    return { quote: null, reason: `没有 slug 为「${characterSlug}」的角色` }
  }

  const baseSql = `
    SELECT l.id AS id, l.text AS text, e.series AS series, e.episode_no AS episode_no,
           l.start_ms AS start_ms, c.name AS character_name
      FROM lines l
      JOIN episodes e ON e.id = l.episode_id
      JOIN characters c ON c.id = l.character_id
     WHERE l.character_id = ?
       AND TRIM(l.text) <> ''
  `
  // 先排除最近播过的；随机取一条
  const exclude = recentIds.filter((id) => Number.isInteger(id))
  const placeholders = exclude.map(() => '?').join(', ')
  const sql = exclude.length > 0 ? `${baseSql} AND l.id NOT IN (${placeholders}) ORDER BY RANDOM() LIMIT 1` : `${baseSql} ORDER BY RANDOM() LIMIT 1`

  let row = db.prepare(sql).get(character.id, ...exclude) as QuoteRow | undefined
  if (!row && exclude.length > 0) {
    // 全播过了：允许重复，但**至少排除上一条**，否则会同一句连播两次
    const lastId = recentIds[recentIds.length - 1]
    row = db.prepare(`${baseSql} AND l.id <> ? ORDER BY RANDOM() LIMIT 1`).get(character.id, lastId) as
      | QuoteRow
      | undefined
  }
  if (!row) {
    // 只剩一条（或库里就一句）：只能重复它，别的选择都没有
    row = db.prepare(`${baseSql} ORDER BY RANDOM() LIMIT 1`).get(character.id) as QuoteRow | undefined
  }
  if (!row) {
    return { quote: null, reason: `「${character.name}」名下还没有台词（台词库为空，或还没做角色标注）` }
  }

  remember(Number(row.id))
  return {
    quote: {
      lineId: Number(row.id),
      text: row.text,
      characterName: row.character_name,
      series: row.series,
      episodeNo: Number(row.episode_no),
      startMs: row.start_ms === null ? null : Number(row.start_ms)
    },
    reason: null
  }
}

/**
 * 读免打扰设置。
 * 真相源是 DP-08 的桌宠设置（`pet.quiet.*`）；这里只是把它翻成气泡逻辑要的窄形状，
 * 免得同一件事在两处各读一遍、各有一个默认值。
 */
export function readQuietHours(db: Database): QuietHours {
  const settings = readPetSettings(db)
  return {
    enabled: settings.quietEnabled,
    startHour: settings.quietStart,
    endHour: settings.quietEnd
  }
}

/** 读"这只桌宠是谁"（`pet.character`，默认 anon） */
export function readPetCharacterSlug(db: Database): string {
  return readPetSettings(db).character
}
