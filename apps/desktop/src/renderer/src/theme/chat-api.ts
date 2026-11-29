/**
 * 聊天的 IPC 桥（P4-T02 / T03）
 *
 * 只把 preload 暴露的 `window.myave.chat*` 包成界面认的接口。
 * 状态机在 composables/useChat.ts（可注入假 api 自检）。
 *
 * 界面能表达的只有：读哪个会话、发哪句话、建/删哪个会话。
 * system prompt、模型、温度都在主进程按角色卡决定 —— 这里递不进去。
 */
import type {
  ChatCharactersResult,
  ChatMessagesResult,
  ChatOkResult,
  ChatSendResponse,
  ChatSessionResult,
  ChatSessionsResult
} from '@shared/chat'

function unavailable(): { ok: false; error: string } {
  return { ok: false, error: '应用接口没准备好（preload 未加载）' }
}

export interface ChatApi {
  characters: () => Promise<ChatCharactersResult>
  sessions: () => Promise<ChatSessionsResult>
  createSession: (input: { characterId: number }) => Promise<ChatSessionResult>
  deleteSession: (input: { sessionId: number }) => Promise<ChatOkResult>
  messages: (input: { sessionId: number }) => Promise<ChatMessagesResult>
  send: (input: { sessionId: number; text: string }) => Promise<ChatSendResponse>
}

export const chatApi: ChatApi = {
  characters() {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.chatCharacters()
  },
  sessions() {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.chatSessions()
  },
  createSession(input) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.chatCreateSession(input)
  },
  deleteSession(input) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.chatDeleteSession(input)
  },
  messages(input) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.chatMessages(input)
  },
  send(input) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.chatSend(input)
  }
}
