/**
 * 聊天的状态机（P4-T02 / T03 界面半）
 *
 * 真相源是库里的 sessions / messages；本文件是它的响应式镜像。
 *
 * 四条规矩：
 *   1. **没配好接口就不假装能聊**：`configured=false` 时输入框禁用，并显示主进程给的原因；
 *   2. 发送时先把用户这句话**乐观显示**在界面上（本地临时一条），成功后用库里返回的两条替换 ——
 *      这样断网时用户也看得见自己说过什么（主进程那边其实也已经落库了）；
 *   3. 一条会话被删掉后，界面必须回到"没选会话"的状态，不能停在一条不存在的会话上；
 *   4. 错误与提示分开放：错误是红字（真失败），提示是中性的（比如"已删除"）。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { chatApi, type ChatApi } from '@renderer/theme/chat-api'
import type { ChatCharacter, ChatMessageRow, ChatSessionSummary } from '@shared/chat'

export interface ChatView {
  characters: Ref<ChatCharacter[]>
  sessions: Ref<ChatSessionSummary[]>
  /** 接口配没配好 */
  configured: Ref<boolean>
  /** 没配好时的原因（主进程给的人话） */
  unconfiguredReason: Ref<string | null>
  /** 当前打开的会话 */
  currentId: Ref<number | null>
  current: ComputedRef<ChatSessionSummary | null>
  messages: Ref<ChatMessageRow[]>
  /** 正在读会话列表 / 消息 */
  loading: Ref<boolean>
  /** 正在等模型回复 */
  sending: Ref<boolean>
  error: Ref<string | null>
  notice: Ref<string | null>
  load: () => Promise<void>
  open: (sessionId: number) => Promise<void>
  createSession: (characterId: number) => Promise<void>
  removeSession: (sessionId: number) => Promise<void>
  send: (text: string) => Promise<void>
}

/** 允许注入 api 便于自检 */
export function createChat(api: ChatApi = chatApi): ChatView {
  const characters = ref<ChatCharacter[]>([])
  const sessions = ref<ChatSessionSummary[]>([])
  const configured = ref(false)
  const unconfiguredReason = ref<string | null>(null)
  const currentId = ref<number | null>(null)
  const messages = ref<ChatMessageRow[]>([])
  const loadingList = ref(false)
  const loadingHistory = ref(false)
  const loading = computed(() => loadingList.value || loadingHistory.value)
  const sending = ref(false)
  const error = ref<string | null>(null)
  const notice = ref<string | null>(null)

  const current = computed(() => sessions.value.find((item) => item.id === currentId.value) ?? null)

  /** 本地乐观消息的 id 用负数，避免和库里的 id 撞上 */
  let optimisticId = -1
  let historyRequest = 0

  async function readHistory(sessionId: number): Promise<void> {
    const request = ++historyRequest
    loadingHistory.value = true
    try {
      const result = await api.messages({ sessionId })
      if (request !== historyRequest || currentId.value !== sessionId) return
      if (result.ok) messages.value = result.messages
      else error.value = result.error
    } catch (err: unknown) {
      if (request === historyRequest && currentId.value === sessionId) {
        error.value = err instanceof Error ? err.message : String(err)
      }
    } finally {
      if (request === historyRequest) loadingHistory.value = false
    }
  }

  return {
    characters,
    sessions,
    configured,
    unconfiguredReason,
    currentId,
    current,
    messages,
    loading,
    sending,
    error,
    notice,

    async load(): Promise<void> {
      loadingList.value = true
      error.value = null
      try {
        const [chars, list] = await Promise.all([api.characters(), api.sessions()])
        if (chars.ok) {
          characters.value = chars.characters
          configured.value = chars.configured
          unconfiguredReason.value = chars.reason
        } else {
          error.value = chars.error
        }
        if (list.ok) {
          sessions.value = list.sessions
          // 当前会话如果已经不在了（比如别处删了），退回"没选"
          if (currentId.value !== null && !list.sessions.some((item) => item.id === currentId.value)) {
            currentId.value = null
            messages.value = []
          }
        } else {
          error.value = list.error
        }
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      } finally {
        loadingList.value = false
      }
    },

    async open(sessionId: number): Promise<void> {
      currentId.value = sessionId
      messages.value = []
      error.value = null
      await readHistory(sessionId)
    },

    async createSession(characterId: number): Promise<void> {
      error.value = null
      notice.value = null
      try {
        const result = await api.createSession({ characterId })
        if (!result.ok) {
          error.value = result.error
          return
        }
        sessions.value = [result.session, ...sessions.value]
        currentId.value = result.session.id
        messages.value = []
        notice.value = `已新建会话：${result.session.title}`
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      }
    },

    async removeSession(sessionId: number): Promise<void> {
      error.value = null
      notice.value = null
      try {
        const result = await api.deleteSession({ sessionId })
        if (!result.ok) {
          error.value = result.error
          return
        }
        sessions.value = sessions.value.filter((item) => item.id !== sessionId)
        if (currentId.value === sessionId) {
          currentId.value = null
          messages.value = []
        }
        notice.value = '会话已删除（连同里面的消息）。'
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      }
    },

    async send(text: string): Promise<void> {
      const sessionId = currentId.value
      if (sessionId === null) {
        error.value = '先选一个会话（或者新建一个）'
        return
      }
      const trimmed = text.trim()
      if (trimmed === '' || sending.value) return
      const historyAtSend = historyRequest
      error.value = null
      notice.value = null
      sending.value = true

      // 乐观显示：用户这句话先出现在界面上，等模型回来再用库里的两条替换
      const temporary: ChatMessageRow = {
        id: optimisticId--,
        sessionId,
        role: 'user',
        content: trimmed,
        createdAt: new Date().toISOString()
      }
      messages.value = [...messages.value, temporary]

      try {
        const result = await api.send({ sessionId, text: trimmed })
        if (currentId.value === sessionId) {
          if (result.ok) {
            if (historyAtSend !== historyRequest || loadingHistory.value) {
              // 等回复时重新打开过此会话，库中可能已包含用户消息。
              await readHistory(sessionId)
            } else {
              messages.value = [...messages.value.filter((row) => row.id !== temporary.id), ...result.messages]
            }
          } else {
            error.value = result.error
          }
        }
        const list = await api.sessions()
        if (list.ok) sessions.value = list.sessions
      } catch (err: unknown) {
        if (currentId.value === sessionId) error.value = err instanceof Error ? err.message : String(err)
      } finally {
        sending.value = false
      }
    }
  }
}

let shared: ChatView | null = null

export function useChat(): ChatView {
  if (!shared) shared = createChat()
  return shared
}

export function resetChatForTest(): void {
  shared = null
}
