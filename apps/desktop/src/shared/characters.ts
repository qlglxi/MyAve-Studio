/**
 * 角色卡的契约、校验与 JSON 读写（P4-T04 自建表单 / P4-T06 导入导出）
 *
 * 三件事：
 *   1. **校验精确到字段**：每个错误都带 `field`（name / persona / temperature…），
 *      界面据此把红字贴在对应输入框下面 —— 任务书明令禁止"输入有误"这种笼统提示；
 *   2. **常见角色卡格式的别名映射**：SiliconTavern 那类卡片用 `char_name` / `description` /
 *      `first_mes` / `mes_example`，这里都认；
 *   3. **未知字段不丢**：认不出的键原样收进 `extra`，由数据层存到 settings（`character.extra.<slug>`），
 *      导出时再拼回去 —— 不做静默丢弃。
 *
 * 本文件不碰库、不碰 electron，单元自检能直接调。
 */

/** 导出文件的格式标记（自己认出自己，别人家的文件也能进来） */
export const CHARACTER_CARD_FORMAT = 'myave-character-card'
export const CHARACTER_CARD_VERSION = 1

/** 字段长度上限（超了直接报字段，不偷偷截断） */
export const LIMITS = {
  name: 40,
  slug: 32,
  nameEn: 80,
  persona: 4000,
  greeting: 500,
  exampleDialogue: 4000
} as const

/** 表单七字段 + 两个可选（罗马音 / 主题色） */
export interface CharacterDraft {
  /** 有 id = 改已有的；没有 = 新建 */
  id?: number
  slug: string
  name: string
  nameEn: string | null
  band: 'mygo' | 'avemujica' | null
  color: string | null
  persona: string
  greeting: string | null
  exampleDialogue: string | null
  temperature: number
}

/** 校验结果：失败时带上具体字段 */
export type CharacterValidation =
  | { ok: true; value: CharacterDraft }
  | { ok: false; field: string; error: string }

/** 角色卡文件里认得的键（含别名） */
const KNOWN_KEYS = new Set([
  'id',
  'slug',
  'name',
  'name_en',
  'nameEn',
  'char_name',
  'character_name',
  'band',
  'color',
  'persona',
  'description',
  'char_persona',
  'greeting',
  'first_mes',
  'char_greeting',
  'example_dialogue',
  'mes_example',
  'exampleDialogue',
  'temperature',
  'temp',
  'is_default',
  'is_enabled',
  'avatar',
  'created_at',
  'updated_at',
  '_format',
  '_version'
])

/** 从对象里按多个别名取字符串 */
function pickString(source: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return null
}

/** 从对象里按多个别名取数字 */
function pickNumber(source: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
  }
  return null
}

/** 主题色：只认 #RRGGBB（界面拿它上色，不能塞任意字符串） */
export function sanitizeColor(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return /^#[0-9a-fA-F]{6}$/.test(text) ? text.toUpperCase() : null
}

/** slug：小写字母数字与连字符，2~32 位；中文名要转成 slug 由调用方给建议 */
export function sanitizeSlug(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim().toLowerCase()
  return /^[a-z0-9][a-z0-9-]{1,31}$/.test(text) ? text : null
}

/** 温度：0~2，保留两位小数 */
export function clampTemperature(value: unknown, fallback = 0.8): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(2, Math.max(0, Math.round(parsed * 100) / 100))
}

/** 由名字给一个 slug 建议（中文名给不出可读 slug，就用 custom- 前缀 + 时间戳尾巴） */
export function suggestSlug(name: string, taken: readonly string[]): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
  const stem = base.length >= 2 ? base : 'custom'
  let candidate = stem
  let index = 2
  while (taken.includes(candidate)) {
    candidate = `${stem}-${index}`
    index += 1
  }
  return candidate
}

/**
 * 校验表单 / 导入的字段。**每一个错误都指明字段**：
 *   { ok:false, field:'name', error:'名字不能为空' }
 */
export function validateCharacterDraft(input: unknown): CharacterValidation {
  if (typeof input !== 'object' || input === null) {
    return { ok: false, field: 'root', error: '角色数据格式不对：应该是一个对象' }
  }
  const raw = input as Record<string, unknown>

  const name = pickString(raw, ['name', 'char_name', 'character_name'])
  if (name === null) return { ok: false, field: 'name', error: '角色名不能为空' }
  if (name.trim().length > LIMITS.name) {
    return { ok: false, field: 'name', error: `角色名最多 ${LIMITS.name} 个字` }
  }

  const slugRaw = pickString(raw, ['slug'])
  const slug = slugRaw === null ? '' : slugRaw
  if (slug !== '' && sanitizeSlug(slug) === null) {
    return {
      ok: false,
      field: 'slug',
      error: 'slug 只能用小写字母、数字与连字符，2~32 位（例如 anon / my-custom-char）'
    }
  }

  const persona = pickString(raw, ['persona', 'description', 'char_persona'])
  if (persona === null) return { ok: false, field: 'persona', error: '人设（persona）不能为空' }
  if (persona.length > LIMITS.persona) {
    return { ok: false, field: 'persona', error: `人设最多 ${LIMITS.persona} 个字（现在 ${persona.length}）` }
  }

  const greeting = pickString(raw, ['greeting', 'first_mes', 'char_greeting'])
  if (greeting !== null && greeting.length > LIMITS.greeting) {
    return { ok: false, field: 'greeting', error: `开场白最多 ${LIMITS.greeting} 个字` }
  }

  const example = pickString(raw, ['example_dialogue', 'mes_example', 'exampleDialogue'])
  if (example !== null && example.length > LIMITS.exampleDialogue) {
    return { ok: false, field: 'exampleDialogue', error: `示例对话最多 ${LIMITS.exampleDialogue} 个字` }
  }

  const bandRaw = typeof raw.band === 'string' ? raw.band.trim() : ''
  if (bandRaw !== '' && bandRaw !== 'mygo' && bandRaw !== 'avemujica') {
    return { ok: false, field: 'band', error: '所属乐队只能是 mygo 或 avemujica（留空也可以）' }
  }

  const colorRaw = raw.color
  const color = colorRaw === undefined || colorRaw === null || colorRaw === '' ? null : sanitizeColor(colorRaw)
  if (colorRaw !== undefined && colorRaw !== null && colorRaw !== '' && color === null) {
    return { ok: false, field: 'color', error: '主题色要写成 #RRGGBB（例如 #FF8899）' }
  }

  const nameEn = pickString(raw, ['name_en', 'nameEn'])
  if (nameEn !== null && nameEn.length > LIMITS.nameEn) {
    return { ok: false, field: 'nameEn', error: `罗马音最多 ${LIMITS.nameEn} 个字符` }
  }

  const temperature = clampTemperature(pickNumber(raw, ['temperature', 'temp']) ?? 0.8)
  const idRaw = pickNumber(raw, ['id'])
  const id = idRaw !== null && Number.isInteger(idRaw) && idRaw > 0 ? Math.floor(idRaw) : undefined

  return {
    ok: true,
    value: {
      id,
      slug,
      name: name.trim(),
      nameEn: nameEn === null ? null : nameEn.trim(),
      band: bandRaw === '' ? null : (bandRaw as 'mygo' | 'avemujica'),
      color,
      persona: persona.trim(),
      greeting: greeting === null ? null : greeting.trim(),
      exampleDialogue: example === null ? null : example.trim(),
      temperature
    }
  }
}

/** 从一张卡里挑出"我们认不出的键"，原样保留（不静默丢） */
export function collectExtraFields(input: Record<string, unknown>): Record<string, unknown> {
  const extra: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (!KNOWN_KEYS.has(key)) extra[key] = value
  }
  return extra
}

/** 导出成一张卡（字段用 snake_case，与主流角色卡一致） */
export interface CharacterCardFile {
  _format: string
  _version: number
  slug: string
  name: string
  name_en: string | null
  band: string | null
  color: string | null
  persona: string
  greeting: string | null
  example_dialogue: string | null
  temperature: number
  is_default: boolean
  /** 导入时保留下来的未知字段（原样拼回去） */
  extra?: Record<string, unknown>
}

/** 一条角色记录（导出的输入） */
export interface CharacterRecord extends CharacterDraft {
  id: number
  isDefault: boolean
  extra: Record<string, unknown> | null
}

/** 把一条记录导出成卡（未知字段铺平在顶层，导回去还能被 collectExtraFields 收回来） */
export function buildCharacterCard(record: CharacterRecord): CharacterCardFile {
  const card: CharacterCardFile = {
    _format: CHARACTER_CARD_FORMAT,
    _version: CHARACTER_CARD_VERSION,
    slug: record.slug,
    name: record.name,
    name_en: record.nameEn,
    band: record.band,
    color: record.color,
    persona: record.persona,
    greeting: record.greeting,
    example_dialogue: record.exampleDialogue,
    temperature: record.temperature,
    is_default: record.isDefault
  }
  const extra = record.extra ?? {}
  const keys = Object.keys(extra)
  if (keys.length > 0) {
    card.extra = extra
    // 同时铺平一份：别的软件读不懂 extra，但铺平的键它们能看见
    for (const key of keys) {
      if (!(key in card)) (card as unknown as Record<string, unknown>)[key] = extra[key]
    }
  }
  return card
}

/** 解析一份导入文件：单卡、数组、或 {characters:[...]} 都认 */
export function parseCharacterFile(text: string): { ok: true; cards: unknown[] } | { ok: false; error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err: unknown) {
    return { ok: false, error: `不是合法的 JSON：${err instanceof Error ? err.message.slice(0, 120) : '解析失败'}` }
  }
  if (Array.isArray(parsed)) return { ok: true, cards: parsed }
  if (typeof parsed === 'object' && parsed !== null) {
    const wrapper = parsed as Record<string, unknown>
    if (Array.isArray(wrapper.characters)) return { ok: true, cards: wrapper.characters }
    if (typeof wrapper.data === 'object' && wrapper.data !== null && !Array.isArray(wrapper.data)) {
      // 有些工具把单卡包在 {data:{...}} 里
      return { ok: true, cards: [wrapper.data] }
    }
    return { ok: true, cards: [parsed] }
  }
  return { ok: false, error: '这个 JSON 里没有角色数据（既不是数组，也不是对象）' }
}

// ---------------------------------------------------------------------------
// IPC 契约
// ---------------------------------------------------------------------------

/** 界面看到的角色（不含 persona 全文：列表用不到，长文另走一条） */
export interface CharacterSummaryRow {
  id: number
  slug: string
  name: string
  band: string | null
  color: string | null
  isDefault: boolean
  temperature: number
}

export type CharactersResult = { ok: true; characters: CharacterSummaryRow[] } | { ok: false; error: string }

export type CharacterDraftResult =
  | { ok: true; characters: CharacterSummaryRow[]; savedSlug: string }
  | { ok: false; error: string; field?: string }

/** 导入报告：每张卡的去向都要说清楚 */
export interface CharacterImportReport {
  inserted: number
  updated: number
  failed: Array<{ name: string; field: string; error: string }>
  /** 保留了多少个未知字段（存进 settings，导出时拼回去） */
  extraFieldCount: number
}

export type CharacterImportResult =
  | { ok: true; report: CharacterImportReport; characters: CharacterSummaryRow[] }
  | { ok: false; error: string }

export type CharacterExportResult = { ok: true; filePath: string; count: number } | { ok: false; error: string }

export type CharacterOkResult = { ok: true; characters: CharacterSummaryRow[] } | { ok: false; error: string }
