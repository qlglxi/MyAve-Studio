/**
 * 桌宠点击行为路由（DP-06「点一下就聊天」）
 *
 * 一句话：点桌宠本体 → 把主窗口叫到前面、切到聊天页、并打开**这只桌宠对应角色**的会话。
 *
 * 三条规矩（都来自任务书）：
 *   1. **角色不硬编码**：身份从设置（`pet.character`）取，再按 `characters.slug` 查库；
 *      把设置改成别的 slug，桌宠就跟着换人，代码里没有一处写着"爱音"；
 *   2. **不在桌宠里复制聊天界面**：这里只负责"选中哪条会话"，消息的读写仍走 P4 的通道；
 *   3. **主窗口关了也能用**：没有主窗口就新建一扇（由壳层注入的 `ensureMainWindow` 负责）。
 *
 * 本文件不 import electron：窗口能力由调用方注入，所以能在探针里跑（传假窗口）。
 */
import type { Database } from 'better-sqlite3'
import { readPetSettings } from '../data/pet-settings'
import { ensureSessionForCharacter } from '../data/chat'
import type { ChatSessionSummary } from '../../shared/chat'

export interface PetChatTarget {
  /** 角色 id（从 slug 查出来的，不是硬编码） */
  characterId: number
  characterName: string
  session: ChatSessionSummary
  /** true = 这次是新开的会话 */
  created: boolean
}

export type PetChatResult = ({ ok: true } & PetChatTarget) | { ok: false; error: string }

/**
 * 解析「点一下之后要打开哪个会话」。
 *
 * 只做数据库那一半（不碰窗口），所以能在探针里直接验：
 *   · 角色来自设置里的 slug；
 *   · 有会话就取最近的一条，没有就新建；
 *   · 角色不存在 / 库里没这个角色 → 如实报错。
 */
export function resolvePetChatTarget(db: Database): PetChatResult {
  const settings = readPetSettings(db)
  const slug = settings.character

  const character = db.prepare('SELECT id, name FROM characters WHERE slug = ?').get(slug) as
    | { id: number; name: string }
    | undefined
  if (!character) {
    return { ok: false, error: `设置里的出场角色「${slug}」在库里找不到（可能被删了，去设置中心换一个）` }
  }

  const { session, created } = ensureSessionForCharacter(db, Number(character.id), `和 ${character.name} 的对话`)
  return {
    ok: true,
    characterId: Number(character.id),
    characterName: character.name,
    session,
    created
  }
}
