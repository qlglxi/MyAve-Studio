/**
 * 数据层 · 角色扮演的三块配置 + 台词语料（P4-T08）
 *
 * 这里只管「存哪儿、怎么读回来」，判断逻辑全在 shared/ 里（有单测）：
 *   · 世界书        -> settings['worldbook.entries']        JSON
 *   · 用户设定框架  -> settings['userprofile.profile']      JSON
 *   · 表情包        -> settings['sticker.packs']           JSON
 *   · 台词语料      -> 现有 lines 表（按 character_id 取真实台词，不新增表）
 *
 * 三条规矩：
 *   1. **坏数据不拖垮聊天**：读出来解析失败就退回默认（世界书=默认背景、用户设定=默认网友），
 *      但**不覆盖**库里的东西 —— 主人回头还能修好它；
 *   2. **写入必须过关**：存之前一律跑 shared 里的 validate，字段错误原样往上传，
 *      界面据此把红字贴到对应输入框；
 *   3. **语料只读**：lines 是台词库（另有导入流程），这一层绝不写它。
 */
import type { Database as DatabaseType } from 'better-sqlite3'
import { readSetting, writeSetting } from './settings'
import {
  DEFAULT_WORLDBOOK,
  coerceWorldbook,
  validateWorldbookBook,
  type WorldbookEntry
} from '@shared/worldbook'
import { coerceUserProfile, validateUserProfile, type UserProfile } from '@shared/user-profile'
import { sanitizeStickerPacks, type StickerPack } from '@shared/stickers'

/** settings 键名（前缀已在 data/settings.ts 白名单里登记） */
export const WORLDBOOK_SETTING_KEY = 'worldbook.entries'
export const USER_PROFILE_SETTING_KEY = 'userprofile.profile'
export const STICKER_SETTING_KEY = 'sticker.packs'

/** 语料样本条数上限（再多就是烧 token 了） */
export const VOICE_SAMPLE_LIMIT = 12
/** 单条样本的长度区间：太短没信息，太长不像聊天 */
export const VOICE_SAMPLE_MIN = 6
export const VOICE_SAMPLE_MAX = 42

function parseJson(text: string | null): unknown {
  if (text === null || text.trim() === '') return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// 世界书
// ---------------------------------------------------------------------------

/** 读世界书：没存过就给默认背景（第一次打开就有一本可用的书） */
export function readWorldbook(db: DatabaseType): WorldbookEntry[] {
  const raw = parseJson(readSetting(db, WORLDBOOK_SETTING_KEY))
  if (raw === null) return DEFAULT_WORLDBOOK.map((entry) => ({ ...entry }))
  return coerceWorldbook(raw)
}

/** 存世界书：校验失败原样返回错误（含 `entries[i].xxx` 字段路径） */
export function saveWorldbook(
  db: DatabaseType,
  input: unknown
): { ok: true; entries: WorldbookEntry[] } | { ok: false; field: string; error: string } {
  const checked = validateWorldbookBook(input)
  if (!checked.ok) return checked
  writeSetting(db, WORLDBOOK_SETTING_KEY, JSON.stringify({ version: 1, entries: checked.value }))
  return { ok: true, entries: checked.value }
}

/** 恢复默认背景（界面上的「恢复默认」按钮） */
export function resetWorldbook(db: DatabaseType): WorldbookEntry[] {
  const entries = DEFAULT_WORLDBOOK.map((entry) => ({ ...entry }))
  writeSetting(db, WORLDBOOK_SETTING_KEY, JSON.stringify({ version: 1, entries }))
  return entries
}

// ---------------------------------------------------------------------------
// 用户设定框架
// ---------------------------------------------------------------------------

/** 读用户设定：没存过就是默认的「网友」档案 */
export function readUserProfile(db: DatabaseType): UserProfile {
  return coerceUserProfile(parseJson(readSetting(db, USER_PROFILE_SETTING_KEY)))
}

/** 存用户设定 */
export function saveUserProfile(
  db: DatabaseType,
  input: unknown
): { ok: true; profile: UserProfile } | { ok: false; field: string; error: string } {
  const checked = validateUserProfile(input)
  if (!checked.ok) return checked
  writeSetting(db, USER_PROFILE_SETTING_KEY, JSON.stringify(checked.value))
  return { ok: true, profile: checked.value }
}

// ---------------------------------------------------------------------------
// 表情包
// ---------------------------------------------------------------------------

/** 读表情包：没存过就用内置那套（十一个包，见 shared/stickers.ts） */
export function readStickerPacks(db: DatabaseType): StickerPack[] {
  const raw = parseJson(readSetting(db, STICKER_SETTING_KEY))
  return sanitizeStickerPacks(raw)
}

/** 存表情包：非法条目直接丢掉，只在一条都不剩时才报错 */
export function saveStickerPacks(db: DatabaseType, input: unknown): StickerPack[] {
  const packs = sanitizeStickerPacks(input)
  writeSetting(db, STICKER_SETTING_KEY, JSON.stringify(packs))
  return packs
}

// ---------------------------------------------------------------------------
// 台词语料（读 lines 表）
// ---------------------------------------------------------------------------

/** 角色 slug（挑贴图包、标题展示都要用，但 ChatCharacterCard 里没有） */
export function readCharacterSlug(db: DatabaseType, characterId: number): string | null {
  const row = db.prepare('SELECT slug FROM characters WHERE id = ?').get(characterId) as
    | { slug: string }
    | undefined
  return row ? String(row.slug) : null
}

/** 语料统计：这个人一共多少条可用台词（界面上显示「语料吃到多少」） */
export function countVoiceLines(db: DatabaseType, characterId: number): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM lines
        WHERE character_id = ? AND text IS NOT NULL
          AND LENGTH(text) BETWEEN ? AND ?`
    )
    .get(characterId, VOICE_SAMPLE_MIN, VOICE_SAMPLE_MAX) as { n: number } | undefined
  return row ? Number(row.n) : 0
}

/**
 * 取这个角色的真实台词当语料样本。
 *
 * 为什么这么挑：
 *   · `importance DESC` 先保住"记得住的台词"；
 *   · 再用 `(id * 7919) % 1009` 打散 —— 固定算式，同一角色每次取到的是同一批
 *     （提示词稳定，缓存命中率高、出问题也好复现），但不同角色之间不撞车；
 *   · 长度卡在 6~42 字：太短没信息，太长不像聊天框里的字；
 *   · 按 text 去重（台词库里有重复导入的句子）。
 */
export function readVoiceSamples(db: DatabaseType, characterId: number, limit = VOICE_SAMPLE_LIMIT): string[] {
  const rows = db
    .prepare(
      `SELECT text FROM lines
        WHERE character_id = ? AND text IS NOT NULL
          AND LENGTH(text) BETWEEN ? AND ?
        ORDER BY importance DESC, ((id * 7919) % 1009) ASC, id ASC
        LIMIT ?`
    )
    .all(characterId, VOICE_SAMPLE_MIN, VOICE_SAMPLE_MAX, Math.max(1, limit * 3)) as Array<{ text: string }>

  const seen = new Set<string>()
  const out: string[] = []
  for (const row of rows) {
    const text = String(row.text ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    if (text === '') continue
    if (seen.has(text)) continue
    seen.add(text)
    out.push(text)
    if (out.length >= limit) break
  }
  return out
}
