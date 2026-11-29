/**
 * 数据层 · 会话与消息（P4-T03）
 *
 * 表是 P1 就定好的 `sessions` / `messages`（外键级联删除），这里只做语义化读写：
 *   · 会话：列 / 建 / 删 / 改标题（发出第一句话后自动用那句话当标题）
 *   · 消息：追加 / 读最近若干条 / 数条数
 *
 * 三条规矩：
 *   · **会话必须挂在一个真实存在的角色上**（外键会拦，这里先给出人话错误）；
 *   · 追加消息要顺手把会话的 `updated_at` 拨到现在，否则会话列表排序会僵住；
 *   · 读消息永远按 id 升序（= 时间顺序），只取**最近** N 条时也从尾部取再翻回来。
 *
 * 本文件不 import electron：库句柄传进来，探针里能直接跑。
 */
import type { Database } from 'better-sqlite3'
import type {
  ChatCharacter,
  ChatCharacterCard,
  ChatMessageRow,
  ChatSessionSummary
} from '../../shared/chat'
import { LAST_MESSAGE_PREVIEW, previewMessage } from '../../shared/chat'

/** 一次最多读多少条消息（界面按一屏来，翻更早的留给后续版本） */
export const MAX_MESSAGES_PER_READ = 200

/** 聊天可用的角色（带"有没有人设 / 问候语"两个布尔，界面据此提示） */
export function listChatCharacters(db: Database): ChatCharacter[] {
  const rows = db
    .prepare(
      `SELECT id, slug, name, band, color,
              persona IS NOT NULL AND TRIM(persona) <> '' AS has_persona,
              greeting IS NOT NULL AND TRIM(greeting) <> '' AS has_greeting
         FROM characters
        WHERE is_enabled = 1
        ORDER BY is_default DESC, band, id`
    )
    .all() as Array<{
    id: number
    slug: string
    name: string
    band: string | null
    color: string | null
    has_persona: number
    has_greeting: number
  }>
  return rows.map((row) => ({
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    band: row.band,
    color: row.color,
    hasPersona: Number(row.has_persona) === 1,
    hasGreeting: Number(row.has_greeting) === 1
  }))
}

/** 读角色卡里拼提示词要用的那几列（persona 只在这一层出现） */
export function readCharacterCard(db: Database, characterId: number): ChatCharacterCard | null {
  const row = db
    .prepare('SELECT id, name, persona, greeting, temperature FROM characters WHERE id = ?')
    .get(characterId) as
    | { id: number; name: string; persona: string | null; greeting: string | null; temperature: number }
    | undefined
  if (!row) return null
  return {
    id: Number(row.id),
    name: row.name,
    persona: row.persona,
    greeting: row.greeting,
    temperature: Number(row.temperature)
  }
}

/** 会话列表：带上角色名、消息条数与最后一条消息（按最近更新排序） */
export function listChatSessions(db: Database): ChatSessionSummary[] {
  const rows = db
    .prepare(
      `SELECT s.id AS id,
              s.character_id AS character_id,
              c.name AS character_name,
              s.title AS title,
              s.updated_at AS updated_at,
              (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count,
              (SELECT m.content FROM messages m WHERE m.session_id = s.id ORDER BY m.id DESC LIMIT 1) AS last_message
         FROM sessions s
         JOIN characters c ON c.id = s.character_id
        ORDER BY s.updated_at DESC, s.id DESC`
    )
    .all() as Array<{
    id: number
    character_id: number
    character_name: string
    title: string
    updated_at: string
    message_count: number
    last_message: string | null
  }>

  return rows.map((row) => ({
    id: Number(row.id),
    characterId: Number(row.character_id),
    characterName: row.character_name,
    title: row.title,
    lastMessage: previewMessage(row.last_message),
    messageCount: Number(row.message_count),
    updatedAt: row.updated_at
  }))
}

/** 读一条会话（找不到就是 null） */
export function readChatSession(db: Database, sessionId: number): ChatSessionSummary | null {
  return listChatSessions(db).find((session) => session.id === sessionId) ?? null
}

/** 建会话：角色必须在库里（找不到抛人话错误） */
export function createChatSession(db: Database, characterId: number, title: string): ChatSessionSummary {
  const card = readCharacterCard(db, characterId)
  if (!card) throw new Error('这个角色不存在，建不了会话')
  const result = db
    .prepare('INSERT INTO sessions (character_id, title) VALUES (?, ?)')
    .run(characterId, title)
  const id = Number(result.lastInsertRowid)
  const session = readChatSession(db, id)
  if (!session) throw new Error('会话建好了但读不回来，这不该发生')
  return session
}

/** 删会话（消息靠外键级联删掉）；返回 true = 真删了 */
export function deleteChatSession(db: Database, sessionId: number): boolean {
  const result = db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId)
  return result.changes > 0
}

/** 改会话标题（发出第一句话后由主进程调用） */
export function updateChatSessionTitle(db: Database, sessionId: number, title: string): boolean {
  const result = db
    .prepare("UPDATE sessions SET title = ?, updated_at = datetime('now') WHERE id = ?")
    .run(title, sessionId)
  return result.changes > 0
}

/** 会话属于哪个角色（发送前要知道用哪张角色卡） */
export function readSessionCharacterId(db: Database, sessionId: number): number | null {
  const row = db.prepare('SELECT character_id FROM sessions WHERE id = ?').get(sessionId) as
    | { character_id: number }
    | undefined
  return row ? Number(row.character_id) : null
}

/**
 * 读最近的消息（升序）。
 * `limit` 是**最近**多少条：SQL 先按 id 倒序取，再翻回来，这样长会话也不会一次拖全表。
 */
export function readChatMessages(db: Database, sessionId: number, limit = MAX_MESSAGES_PER_READ): ChatMessageRow[] {
  const capped = Math.max(1, Math.min(Math.floor(limit), MAX_MESSAGES_PER_READ))
  const rows = db
    .prepare(
      `SELECT id, session_id, role, content, created_at
         FROM messages
        WHERE session_id = ?
        ORDER BY id DESC
        LIMIT ?`
    )
    .all(sessionId, capped) as Array<{
    id: number
    session_id: number
    role: string
    content: string
    created_at: string
  }>

  return rows
    .map((row) => ({
      id: Number(row.id),
      sessionId: Number(row.session_id),
      role: row.role === 'user' ? ('user' as const) : ('assistant' as const),
      content: row.content,
      createdAt: row.created_at
    }))
    .reverse()
}

/** 追加一条消息，并把会话的 updated_at 拨到现在 */
export function appendChatMessage(
  db: Database,
  sessionId: number,
  role: 'user' | 'assistant',
  content: string
): ChatMessageRow {
  const exists = db.prepare('SELECT 1 AS ok FROM sessions WHERE id = ?').get(sessionId) as { ok: number } | undefined
  if (!exists) throw new Error('这个会话不在了（可能刚被删掉），刷新一下会话列表')
  if (content.trim() === '') throw new Error('消息内容不能为空')
  const result = db.prepare('INSERT INTO messages (session_id, role, content) VALUES (?, ?, ?)').run(sessionId, role, content)
  db.prepare("UPDATE sessions SET updated_at = datetime('now') WHERE id = ?").run(sessionId)
  const row = db
    .prepare('SELECT id, session_id, role, content, created_at FROM messages WHERE id = ?')
    .get(Number(result.lastInsertRowid)) as {
    id: number
    session_id: number
    role: string
    content: string
    created_at: string
  }
  return {
    id: Number(row.id),
    sessionId: Number(row.session_id),
    role: row.role === 'user' ? 'user' : 'assistant',
    content: row.content,
    createdAt: row.created_at
  }
}

/** 会话消息条数（界面显示"共 N 条"用） */
export function countChatMessages(db: Database, sessionId: number): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM messages WHERE session_id = ?').get(sessionId) as
    | { n: number }
    | undefined
  return Number(row?.n ?? 0)
}

/** 最后一条消息预览的长度（与 shared 那边同一口径，导出给探针断言用） */
export const LAST_PREVIEW = LAST_MESSAGE_PREVIEW

/**
 * 「点桌宠进入聊天」（DP-06）用：找这个角色**最近更新**的会话。
 * 找不到就返回 null —— 要不要新建由调用方决定（读函数不写库）。
 */
export function findLatestSessionForCharacter(db: Database, characterId: number): ChatSessionSummary | null {
  const row = db
    .prepare('SELECT id FROM sessions WHERE character_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1')
    .get(characterId) as { id: number } | undefined
  if (!row) return null
  return readChatSession(db, Number(row.id))
}

/**
 * 「点桌宠进入聊天」：有会话就回最近的那条，没有就新建一条。
 * 返回 { session, created } —— created 让调用方能如实告诉界面"这是新开的"。
 */
export function ensureSessionForCharacter(
  db: Database,
  characterId: number,
  title: string
): { session: ChatSessionSummary; created: boolean } {
  const existing = findLatestSessionForCharacter(db, characterId)
  if (existing) return { session: existing, created: false }
  return { session: createChatSession(db, characterId, title), created: true }
}
