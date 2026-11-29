/**
 * 数据层 · 角色的建 / 改 / 删 / 导入 / 导出（P4-T04 自建表单 + P4-T06 导入导出）
 *
 * 三条硬规矩（都来自任务书）：
 *   1. **校验精确到字段**：唯一约束撞车也要翻译成"哪个字段"（slug 重复 / 名字重复），
 *      不给界面一句笼统的"输入有误"；
 *   2. **非法输入不落库**：一批导入里坏的那几张只记进失败清单，好的照常进；
 *   3. **未知字段不丢**：认不出的键存进 settings 的 `character.extra.<slug>`，导出时原样拼回去。
 *
 * 另外两条保护：
 *   · 内置的 10 个角色（is_default=1）**不许删**；
 *   · 改内置角色只允许改可编辑字段（人设/开场白/温度等），slug 与 name 的唯一性照常校验。
 *
 * 本文件不 import electron：库句柄传进来，探针里能直接跑。
 */
import type { Database } from 'better-sqlite3'
import {
  buildCharacterCard,
  collectExtraFields,
  sanitizeSlug,
  validateCharacterDraft
} from '../../shared/characters'
import type {
  CharacterCardFile,
  CharacterDraft,
  CharacterImportReport,
  CharacterRecord,
  CharacterSummaryRow
} from '../../shared/characters'
import { readSetting, writeSetting } from './settings'

/** 未知字段存在 settings 里的键前缀（与 settings.ts 的白名单一致） */
const EXTRA_PREFIX = 'character.extra.'

function summaryFrom(row: {
  id: number
  slug: string
  name: string
  band: string | null
  color: string | null
  is_default: number
  temperature: number
}): CharacterSummaryRow {
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    band: row.band,
    color: row.color,
    isDefault: Number(row.is_default) === 1,
    temperature: Number(row.temperature)
  }
}

/** 角色列表（含内置，按内置在前、再按 id） */
export function listCharacterRows(db: Database): CharacterSummaryRow[] {
  const rows = db
    .prepare(
      `SELECT id, slug, name, band, color, is_default, temperature
         FROM characters
        ORDER BY is_default DESC, id`
    )
    .all() as Array<{
    id: number
    slug: string
    name: string
    band: string | null
    color: string | null
    is_default: number
    temperature: number
  }>
  return rows.map(summaryFrom)
}

/** 读一条完整记录（含人设与"导入时保留的未知字段"） */
export function readCharacterRecord(db: Database, id: number): CharacterRecord | null {
  const row = db
    .prepare(
      `SELECT id, slug, name, name_en, band, color, persona, greeting, example_dialogue,
              temperature, is_default
         FROM characters WHERE id = ?`
    )
    .get(id) as
    | {
        id: number
        slug: string
        name: string
        name_en: string | null
        band: string | null
        color: string | null
        persona: string
        greeting: string | null
        example_dialogue: string | null
        temperature: number
        is_default: number
      }
    | undefined
  if (!row) return null

  let extra: Record<string, unknown> | null = null
  const rawExtra = readSetting(db, `${EXTRA_PREFIX}${row.slug}`)
  if (rawExtra) {
    try {
      const parsed = JSON.parse(rawExtra) as Record<string, unknown>
      extra = typeof parsed === 'object' && parsed !== null ? parsed : null
    } catch {
      extra = null
    }
  }

  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    nameEn: row.name_en,
    band: (row.band as 'mygo' | 'avemujica' | null) ?? null,
    color: row.color,
    persona: row.persona,
    greeting: row.greeting,
    exampleDialogue: row.example_dialogue,
    temperature: Number(row.temperature),
    isDefault: Number(row.is_default) === 1,
    extra
  }
}

/** slug 是否被别的角色占了（`exceptId` 用于"改自己"时排除自己） */
function slugTaken(db: Database, slug: string, exceptId?: number): boolean {
  const row = db.prepare('SELECT id FROM characters WHERE slug = ?').get(slug) as { id: number } | undefined
  if (!row) return false
  return exceptId === undefined || Number(row.id) !== exceptId
}

/** 名字是否被别的角色占了 */
function nameTaken(db: Database, name: string, exceptId?: number): boolean {
  const row = db.prepare('SELECT id FROM characters WHERE name = ?').get(name) as { id: number } | undefined
  if (!row) return false
  return exceptId === undefined || Number(row.id) !== exceptId
}

/** 建 / 改一个角色；返回保存后的 slug。校验失败抛 `CharacterFieldError`（带 field） */
export class CharacterFieldError extends Error {
  field: string
  constructor(field: string, message: string) {
    super(message)
    this.field = field
  }
}

export function saveCharacter(db: Database, input: unknown): string {
  const checked = validateCharacterDraft(input)
  if (!checked.ok) throw new CharacterFieldError(checked.field, checked.error)
  const draft: CharacterDraft = checked.value

  const existing = draft.id === undefined ? null : readCharacterRecord(db, draft.id)
  if (draft.id !== undefined && existing === null) {
    throw new CharacterFieldError('id', '这条角色不在了（可能刚被删掉），刷新一下再试')
  }

  // slug：新建必填；改的时候沿用原来的（防止一改就把会话指丢）
  const slug = existing ? existing.slug : sanitizeSlug(draft.slug)
  if (!slug) {
    throw new CharacterFieldError('slug', 'slug 只能用小写字母、数字与连字符，2~32 位')
  }
  if (!existing && slugTaken(db, slug)) {
    throw new CharacterFieldError('slug', `slug「${slug}」已经有角色在用了，换一个`)
  }
  if (nameTaken(db, draft.name, existing?.id)) {
    throw new CharacterFieldError('name', `名字「${draft.name}」已经有角色在用了，换一个`)
  }

  if (existing) {
    db.prepare(
      `UPDATE characters
          SET name = ?, name_en = ?, band = ?, color = ?, persona = ?, greeting = ?,
              example_dialogue = ?, temperature = ?, updated_at = datetime('now')
        WHERE id = ?`
    ).run(
      draft.name,
      draft.nameEn,
      draft.band,
      draft.color,
      draft.persona,
      draft.greeting,
      draft.exampleDialogue,
      draft.temperature,
      existing.id
    )
    return existing.slug
  }

  db.prepare(
    `INSERT INTO characters (slug, name, name_en, band, color, persona, greeting, example_dialogue,
                             temperature, is_default, is_enabled)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1)`
  ).run(
    slug,
    draft.name,
    draft.nameEn,
    draft.band,
    draft.color,
    draft.persona,
    draft.greeting,
    draft.exampleDialogue,
    draft.temperature
  )
  return slug
}

/** 删自建角色（内置的不许删）；顺带清掉它保留的未知字段 */
export function deleteCharacter(db: Database, id: number): boolean {
  const record = readCharacterRecord(db, id)
  if (!record) return false
  if (record.isDefault) {
    throw new CharacterFieldError('id', '这是内置角色，不能删（可以改人设）')
  }
  db.prepare('DELETE FROM characters WHERE id = ?').run(id)
  // 会话会随外键级联删除；未知字段存在 settings 里，得手动清
  try {
    db.prepare("DELETE FROM settings WHERE key = ?").run(`${EXTRA_PREFIX}${record.slug}`)
  } catch {
    // settings 清理失败不影响角色删除本身
  }
  return true
}

/**
 * 导入一批角色卡。
 * 单张坏掉只记进 failed（带字段名），不影响其它张；未知字段存进 settings。
 */
export function importCharacterCards(db: Database, cards: unknown[]): CharacterImportReport {
  const report: CharacterImportReport = { inserted: 0, updated: 0, failed: [], extraFieldCount: 0 }

  const run = db.transaction(() => {
    for (const card of cards) {
      const raw = (typeof card === 'object' && card !== null ? card : {}) as Record<string, unknown>
      const nameForReport =
        typeof raw.name === 'string' ? raw.name : typeof raw.char_name === 'string' ? raw.char_name : '(未命名)'
      const checked = validateCharacterDraft(raw)
      if (!checked.ok) {
        report.failed.push({ name: nameForReport, field: checked.field, error: checked.error })
        continue
      }

      try {
        const existing = db.prepare('SELECT id FROM characters WHERE slug = ?').get(checked.value.slug) as
          | { id: number }
          | undefined
        // slug 已经有人用：按"更新这张卡"处理（导入同一份文件应该幂等，而不是撞唯一约束）
        const payload = existing
          ? { ...raw, id: Number(existing.id), slug: checked.value.slug }
          : { ...raw, slug: checked.value.slug }
        saveCharacter(db, payload)
        if (existing) report.updated += 1
        else report.inserted += 1

        // 未知字段：原样存起来（导出时拼回去）
        const extra = collectExtraFields(raw)
        const extraKeys = Object.keys(extra)
        if (extraKeys.length > 0) {
          report.extraFieldCount += extraKeys.length
          const slug = existing ? checked.value.slug : checked.value.slug
          writeSetting(db, `${EXTRA_PREFIX}${slug}`, JSON.stringify(extra))
        }
      } catch (err: unknown) {
        if (err instanceof CharacterFieldError) {
          report.failed.push({ name: nameForReport, field: err.field, error: err.message })
        } else {
          report.failed.push({
            name: nameForReport,
            field: 'root',
            error: err instanceof Error ? err.message.slice(0, 160) : String(err)
          })
        }
      }
    }
  })
  run()
  return report
}

/** 导出：不传 id 就导出全部（内置在前） */
export function exportCharacterCards(db: Database, ids?: number[]): CharacterCardFile[] {
  const targets: number[] =
    ids && ids.length > 0
      ? ids
      : (db.prepare('SELECT id FROM characters ORDER BY is_default DESC, id').all() as Array<{ id: number }>).map(
          (row) => Number(row.id)
        )
  const cards: CharacterCardFile[] = []
  for (const id of targets) {
    const record = readCharacterRecord(db, id)
    if (record) cards.push(buildCharacterCard(record))
  }
  return cards
}
