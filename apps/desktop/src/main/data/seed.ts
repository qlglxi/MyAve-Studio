/**
 * 数据层 · 首次启动播种（打包版的关键一环）
 *
 * 为什么需要它：`db/seed/*.json` 是**唯一真相源**，但原先只有 Python 脚本（db/seed_characters.py、
 * db/seed_episodes.py）会把它灌进库。开发机上主人跑过 Python，所以库里有人有集；
 * **装出来的应用没人替它跑 Python** —— 实测打包版冒烟 `characters=0 episodes=0`，
 * 装完就是空库（P4 的"10 个默认角色"直接塌掉）。这里补上应用侧那一步。
 *
 * 语义与 Python 侧保持一致（同一份 JSON、同一批 upsert 语句、同样幂等）：
 *   - episodes：按 (series, episode_no) 唯一约束 upsert；
 *   - characters：按 slug 唯一约束 upsert，`avatar` 读 JSON 里的素材相对路径（2026-11-19 主人出图后不再固定 NULL）。
 *
 * 边界：本层不 import electron（路径由壳层的 data-paths.ts 算好传进来）。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Database as DatabaseType } from 'better-sqlite3'
import originalDialogue from './character-dialogue-v1.json'
import { readSetting, writeSetting } from './settings'

/** 一份播种结果（打日志、写探针都用它） */
export interface SeedSectionResult {
  /** 播种后表里的总行数 */
  total: number
  /** 本次实际写入的行数（幂等复跑为 0） */
  inserted: number
}

export interface SeedResult {
  episodes: SeedSectionResult
  characters: SeedSectionResult
  /** true = 库里本来就有数据，这次什么都没写 */
  skipped: boolean
}

export interface SeedOptions {
  /** db/seed 目录（壳层用 resolveSeedDir 算好） */
  seedDir: string
  /**
   * 只在两张表都空的时候播种（默认 true）。
   * 这一条是**保护主人的数据**：装好的应用里主人可能改过角色卡，升级时不该被 seed 覆盖回去。
   */
  onlyIfEmpty?: boolean
}

export interface SeedFiles {
  episodesFile: string
  charactersFile: string
}

/** 列出一份 seed 需要的两个文件（探针与壳层共用，免得两处各拼一次） */
export function seedFilesIn(seedDir: string): SeedFiles {
  return {
    episodesFile: join(seedDir, 'episodes.json'),
    charactersFile: join(seedDir, 'characters.json')
  }
}

function readJsonArray(file: string): unknown[] {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (err: unknown) {
    throw new Error(`播种失败：读不到 ${file}（${err instanceof Error ? err.message : String(err)}）`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err: unknown) {
    throw new Error(`播种失败：${file} 不是合法 JSON（${err instanceof Error ? err.message : String(err)}）`)
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`播种失败：${file} 顶层应当是数组`)
  }
  return parsed
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    throw new Error('播种失败：seed 条目应当是对象')
  }
  return value as Record<string, unknown>
}

function requireString(source: Record<string, unknown>, key: string, where: string): string {
  const value = source[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`播种失败：${where} 的 ${key} 必须是非空字符串`)
  }
  return value
}

function optionalString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key]
  if (value === null || value === undefined || value === '') return null
  return typeof value === 'string' ? value : String(value)
}

function requireNumber(source: Record<string, unknown>, key: string, where: string): number {
  const value = source[key]
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`播种失败：${where} 的 ${key} 必须是数字`)
  }
  return value
}

function countRows(db: DatabaseType, table: string): number {
  const row = db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }
  return Number(row.n)
}

/** episodes：与 db/seed_episodes.py 同一批语句（(series, episode_no) 唯一约束 upsert） */
function seedEpisodes(db: DatabaseType, rows: unknown[]): SeedSectionResult {
  const before = countRows(db, 'episodes')
  const stmt = db.prepare(
    `INSERT INTO episodes(series, episode_no, title, air_date)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(series, episode_no) DO UPDATE SET
       title = excluded.title,
       air_date = excluded.air_date`
  )
  const run = db.transaction((items: unknown[]) => {
    for (const item of items) {
      const row = asRecord(item)
      const where = `episodes 第 ${rows.indexOf(item) + 1} 条`
      stmt.run(
        requireString(row, 'series', where),
        requireNumber(row, 'episode_no', where),
        optionalString(row, 'title'),
        optionalString(row, 'air_date')
      )
    }
  })
  run(rows)
  const total = countRows(db, 'episodes')
  return { total, inserted: total - before }
}

/** characters：与 db/seed_characters.py 同一批语句（slug 唯一约束 upsert；avatar 读 JSON，缺省 NULL） */
function seedCharacters(db: DatabaseType, rows: unknown[]): SeedSectionResult {
  const before = countRows(db, 'characters')
  const stmt = db.prepare(
    `INSERT INTO characters(
       slug, name, name_en, band, color, avatar, persona, greeting,
       example_dialogue, temperature, is_default, is_enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
     ON CONFLICT(slug) DO UPDATE SET
       name             = excluded.name,
       name_en          = excluded.name_en,
       band             = excluded.band,
       color            = excluded.color,
       avatar           = excluded.avatar,
       persona          = excluded.persona,
       greeting         = excluded.greeting,
       example_dialogue = excluded.example_dialogue,
       temperature      = excluded.temperature,
       is_default       = excluded.is_default,
       is_enabled       = excluded.is_enabled,
       updated_at       = datetime('now')`
  )
  const run = db.transaction((items: unknown[]) => {
    for (const item of items) {
      const row = asRecord(item)
      const where = `characters 第 ${rows.indexOf(item) + 1} 条`
      stmt.run(
        requireString(row, 'slug', where),
        requireString(row, 'name', where),
        optionalString(row, 'name_en'),
        requireString(row, 'band', where),
        optionalString(row, 'color'),
        optionalString(row, 'avatar'),
        requireString(row, 'persona', where),
        optionalString(row, 'greeting'),
        requireString(row, 'example_dialogue', where),
        requireNumber(row, 'temperature', where),
        requireNumber(row, 'is_default', where),
        requireNumber(row, 'is_enabled', where)
      )
    }
  })
  run(rows)
  const total = countRows(db, 'characters')
  return { total, inserted: total - before }
}

/**
 * 首次启动播种。**幂等**：同一份 seed 反复跑不会多出行，也不会改主键。
 * `onlyIfEmpty`（默认 true）下，库里已有数据就直接跳过 —— 保护主人的改动。
 */
export function seedDefaults(db: DatabaseType, options: SeedOptions): SeedResult {
  const onlyIfEmpty = options.onlyIfEmpty ?? true
  const files = seedFilesIn(options.seedDir)

  // BEGIN IMMEDIATE covers the emptiness check and both writes. Nested seed
  // transactions become savepoints, so a failure rolls back the entire seed.
  return db.transaction((): SeedResult => {
    if (onlyIfEmpty && (countRows(db, 'episodes') > 0 || countRows(db, 'characters') > 0)) {
      return {
        skipped: true,
        episodes: { total: countRows(db, 'episodes'), inserted: 0 },
        characters: { total: countRows(db, 'characters'), inserted: 0 }
      }
    }
    const episodeRows = readJsonArray(files.episodesFile)
    const characterRows = readJsonArray(files.charactersFile)
    const episodes = seedEpisodes(db, episodeRows)
    const characters = seedCharacters(db, characterRows)
    return { skipped: false, episodes, characters }
  }).immediate()
}

/** 播种结果的一行日志（机器可核对） */
export function describeSeedResult(result: SeedResult): string {
  return JSON.stringify({
    skipped: result.skipped,
    episodes: result.episodes,
    characters: result.characters
  })
}

// ---------------------------------------------------------------------------
// 人设刷新（P4-T10）
// ---------------------------------------------------------------------------

/**
 * 这批角色卡的版本号。**改了 `db/seed/characters.json` 里的人设/问候语/示例对话就 +1**，
 * 老库启动时才会把人设换到新的那批。
 */
export const CHARACTER_SEED_VERSION = 2

const CHARACTER_SEED_KEY = 'seed.characters.version'

export interface PersonaRefreshResult {
  /** 实际被换掉的卡片数 */
  updated: number
  /** 处理完记下的版本号 */
  version: number
  /** true = 版本没变，一行都没动 */
  skipped: boolean
}

/** v1 → v2：只替换仍与 v1 种子相同的字段，保留用户对其余字段的编辑。 */
export function refreshDefaultCharacters(db: DatabaseType, options: { seedDir: string }): PersonaRefreshResult {
  const files = seedFilesIn(options.seedDir)
  const done = db.transaction((): PersonaRefreshResult => {
    const stored = readSetting(db, CHARACTER_SEED_KEY)
    if (stored !== null && Number(stored) >= CHARACTER_SEED_VERSION) {
      return { updated: 0, version: Number(stored), skipped: true }
    }

    // v1 对照来自 b1607f6 的 db/seed/characters.json，随主进程打包。
    const previous = new Map(Object.entries(originalDialogue))
    const update = db.prepare(`
      UPDATE characters SET
        persona = CASE WHEN persona IS @oldPersona THEN @persona ELSE persona END,
        greeting = CASE WHEN greeting IS @oldGreeting THEN @greeting ELSE greeting END,
        example_dialogue = CASE WHEN example_dialogue IS @oldExample THEN @example ELSE example_dialogue END,
        temperature = CASE WHEN temperature IS @oldTemperature THEN @temperature ELSE temperature END,
        updated_at = datetime('now')
      WHERE slug = @slug AND is_default = 1 AND (
        (persona IS @oldPersona AND persona IS NOT @persona) OR
        (greeting IS @oldGreeting AND greeting IS NOT @greeting) OR
        (example_dialogue IS @oldExample AND example_dialogue IS NOT @example) OR
        (temperature IS @oldTemperature AND temperature IS NOT @temperature)
      )`)
    let updated = 0
    for (const item of readJsonArray(files.charactersFile)) {
      const row = asRecord(item)
      const slug = requireString(row, 'slug', 'characters')
      const old = previous.get(slug)
      if (!old) continue
      updated += update.run({
        slug,
        persona: requireString(row, 'persona', slug),
        greeting: optionalString(row, 'greeting'),
        example: requireString(row, 'example_dialogue', slug),
        temperature: requireNumber(row, 'temperature', slug),
        oldPersona: old.persona,
        oldGreeting: old.greeting,
        oldExample: old.example_dialogue,
        oldTemperature: old.temperature
      }).changes
    }
    writeSetting(db, CHARACTER_SEED_KEY, String(CHARACTER_SEED_VERSION))
    return { updated, version: CHARACTER_SEED_VERSION, skipped: false }
  })
  return done.immediate()
}

/** 人设刷新的一行日志 */
export function describePersonaRefresh(result: PersonaRefreshResult): string {
  return JSON.stringify(result)
}
