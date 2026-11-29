/**
 * IPC · AI 聊天（P4-T02 界面 / P4-T03 持久化）
 *
 * 六条 invoke，全部语义化：
 *   chat:characters -> 能聊的角色（带"有没有人设"）+ 网关配没配好
 *   chat:sessions   -> 会话列表（按最近更新）
 *   chat:create     -> 新建会话（挂在一个角色上）
 *   chat:delete     -> 删会话（消息级联删）
 *   chat:messages   -> 读某个会话的消息（最近若干条，升序）
 *   chat:send       -> 发一句话：落库 → 调网关 → 落库 → 回这两条
 *
 * 边界（与其它通道一致）：
 *   · 渲染层说不出 system prompt（主进程按角色卡拼），也说不出模型 / 温度；
 *   · 没配好接口时**不假装能聊**：`configured=false` + 一句人话原因，界面据此引导去设置中心；
 *   · 网关的错误文案已经过脱敏（P2-T11），这里只做截断。
 */
import { ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import {
  MAX_CHAT_TEXT,
  buildRoleplayPrompt,
  buildWireMessages,
  makeSessionTitle,
  sanitizeChatText
} from '@shared/chat'
import { WORLDBOOK_SCAN_MESSAGES } from '@shared/worldbook'
import type {
  ChatCharactersResult,
  ChatMessageRow,
  ChatMessagesResult,
  ChatOkResult,
  ChatSendResponse,
  ChatSessionResult,
  ChatSessionsResult
} from '@shared/chat'
import type { AiService } from '@main/ai/service'
import {
  MAX_MESSAGES_PER_READ,
  appendChatMessage,
  createChatSession,
  deleteChatSession,
  listChatCharacters,
  listChatSessions,
  readCharacterCard,
  readChatMessages,
  readChatSession,
  readSessionCharacterId,
  updateChatSessionTitle
} from '@main/data/chat'
import {
  countVoiceLines,
  readCharacterSlug,
  readStickerPacks,
  readUserProfile,
  readVoiceSamples,
  readWorldbook
} from '@main/data/roleplay'
import type { DbContext } from './db'

/** 把异常收成"给人看的、不含内部细节"的一句话（与其它通道一个规矩） */
function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.length > 240 ? message.slice(0, 240) : message
}

/** 网关没配好时给界面的那句引导（要具体到"去哪儿点哪里"） */
const UNCONFIGURED_HINT = '还没配好 AI 接口：到「设置中心」填一份配置（地址 + 模型 + 密钥），点「用它」之后再回来聊。'

export function registerChatHandlers(context: DbContext, getAi: () => AiService | null): () => void {
  ipcMain.handle(IpcChannel.ChatCharacters, (): ChatCharactersResult => {
    try {
      if (!context.ok) return { ok: false, error: `聊天现在用不了：数据库没打开（${context.error}）` }
      const characters = listChatCharacters(context.handle.db)
      const gateway = getAi()?.currentGateway() ?? null
      const config = getAi()?.currentConfig() ?? null
      return {
        ok: true,
        characters,
        configured: gateway !== null,
        reason: gateway === null ? (config === null ? UNCONFIGURED_HINT : `「${config.name}」还缺可用的密钥`) : null
      }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.ChatSessions, (): ChatSessionsResult => {
    try {
      if (!context.ok) return { ok: false, error: `聊天现在用不了：数据库没打开（${context.error}）` }
      return { ok: true, sessions: listChatSessions(context.handle.db) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.ChatCreate, (_event, input: unknown): ChatSessionResult => {
    try {
      if (!context.ok) return { ok: false, error: `聊天现在用不了：数据库没打开（${context.error}）` }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const characterId = Number(payload.characterId)
      if (!Number.isInteger(characterId) || characterId < 1) {
        return { ok: false, error: '先选一个角色再新建会话' }
      }
      const card = readCharacterCard(context.handle.db, characterId)
      if (!card) return { ok: false, error: '这个角色不存在' }
      const session = createChatSession(context.handle.db, characterId, `和 ${card.name} 的对话`)
      return { ok: true, session }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.ChatDelete, (_event, input: unknown): ChatOkResult => {
    try {
      if (!context.ok) return { ok: false, error: `聊天现在用不了：数据库没打开（${context.error}）` }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const sessionId = Number(payload.sessionId)
      if (!Number.isInteger(sessionId) || sessionId < 1) return { ok: false, error: '会话 id 不对' }
      const removed = deleteChatSession(context.handle.db, sessionId)
      if (!removed) return { ok: false, error: '这个会话不在了（可能已经删过）' }
      return { ok: true }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.ChatMessages, (_event, input: unknown): ChatMessagesResult => {
    try {
      if (!context.ok) return { ok: false, error: `聊天现在用不了：数据库没打开（${context.error}）` }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const sessionId = Number(payload.sessionId)
      if (!Number.isInteger(sessionId) || sessionId < 1) return { ok: false, error: '会话 id 不对' }
      const session = readChatSession(context.handle.db, sessionId)
      if (!session) return { ok: false, error: '这个会话不在了（可能刚被删掉），刷新一下会话列表' }
      return { ok: true, messages: readChatMessages(context.handle.db, sessionId, MAX_MESSAGES_PER_READ) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.ChatSend, async (_event, input: unknown): Promise<ChatSendResponse> => {
    try {
      if (!context.ok) return { ok: false, error: `聊天现在用不了：数据库没打开（${context.error}）` }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const sessionId = Number(payload.sessionId)
      if (!Number.isInteger(sessionId) || sessionId < 1) return { ok: false, error: '会话 id 不对' }

      const text = sanitizeChatText(payload.text)
      if (text === null) return { ok: false, error: `消息不能为空（最多 ${MAX_CHAT_TEXT} 字）` }

      const db = context.handle.db
      const session = readChatSession(db, sessionId)
      if (!session) return { ok: false, error: '这个会话不在了（可能刚被删掉），刷新一下会话列表' }
      const characterId = readSessionCharacterId(db, sessionId)
      if (characterId === null) return { ok: false, error: '这个会话没有关联角色' }
      const card = readCharacterCard(db, characterId)
      if (!card) return { ok: false, error: '这个角色不在了' }

      const service = getAi()
      const gateway = service?.currentGateway() ?? null
      if (!gateway) {
        return { ok: false, error: UNCONFIGURED_HINT }
      }

      const history = readChatMessages(db, sessionId, 200).map((row) => ({ role: row.role, content: row.content }))

      // 系统提示词在主进程拼（渲染层说不出它）：角色卡 + 世界书 + 用户设定 + 语料 + 表情包 + 聊天规矩。
      // 触发词扫描看最近几条，加上这次这句话 —— 聊到「CRYCHIC」才把旧事挂上来，没聊到就不占 token。
      const scanTexts = [
        ...history.slice(-WORLDBOOK_SCAN_MESSAGES).map((item) => item.content),
        text
      ]
      const systemPrompt = buildRoleplayPrompt({
        card,
        slug: readCharacterSlug(db, characterId) ?? '',
        profile: readUserProfile(db),
        worldbook: readWorldbook(db),
        scanTexts,
        voice: {
          samples: readVoiceSamples(db, characterId),
          total: countVoiceLines(db, characterId)
        },
        stickerPacks: readStickerPacks(db)
      })
      const wire = buildWireMessages({ card, history, text, systemPrompt })

      // 先落库再请求：万一请求超时/断网，用户这句话也不会丢（重试时还能看到自己说过什么）
      const userRow = appendChatMessage(db, sessionId, 'user', text)
      if (session.messageCount === 0) {
        // 第一句话顺手当标题：比"和 XX 的对话"更好认
        updateChatSessionTitle(db, sessionId, makeSessionTitle(text, session.title))
      }

      const result = await gateway.complete({ messages: wire, temperature: card.temperature })
      if (!result.ok) {
        // 请求失败：用户那句话已经存下了，助手这条不写 —— 界面会把失败原因摊出来
        const message = result.error.message.length > 240 ? result.error.message.slice(0, 240) : result.error.message
        return { ok: false, error: `这次没发出去（你的话已经存下来了）：${message}` }
      }

      const reply = result.value.content.trim()
      if (reply === '') {
        return { ok: false, error: '对方返回了空内容（你的话已经存下来了），换个说法再试一次' }
      }
      const assistantRow: ChatMessageRow = appendChatMessage(db, sessionId, 'assistant', reply)

      return {
        ok: true,
        messages: [userRow, assistantRow],
        usage: result.value.usage,
        model: result.value.model || null
      }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.ChatCharacters)
    ipcMain.removeHandler(IpcChannel.ChatSessions)
    ipcMain.removeHandler(IpcChannel.ChatCreate)
    ipcMain.removeHandler(IpcChannel.ChatDelete)
    ipcMain.removeHandler(IpcChannel.ChatMessages)
    ipcMain.removeHandler(IpcChannel.ChatSend)
  }
}
