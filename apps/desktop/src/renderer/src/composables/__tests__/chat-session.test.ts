import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatMessageRow, ChatMessagesResult, ChatSendResponse } from '@shared/chat'
import { chatApi } from '@renderer/theme/chat-api'
import { createChat } from '../useChat'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function message(id: number, sessionId: number): ChatMessageRow {
  return { id, sessionId, role: 'user', content: String(id), createdAt: '' }
}

test('迟到的历史记录不能覆盖新打开的会话', async () => {
  const first = deferred<ChatMessagesResult>()
  const chat = createChat({
    ...chatApi,
    messages: async ({ sessionId }) => sessionId === 1
      ? first.promise
      : { ok: true, messages: [message(2, 2)] }
  })
  const opening = chat.open(1)
  await chat.open(2)
  first.resolve({ ok: true, messages: [message(1, 1)] })
  await opening
  assert.deepEqual(chat.messages.value, [message(2, 2)])
})

test('等待回复时切换会话，回复只属于发送时的会话', async () => {
  const reply = deferred<ChatSendResponse>()
  const chat = createChat({
    ...chatApi,
    messages: async ({ sessionId }) => ({ ok: true, messages: [message(sessionId, sessionId)] }),
    sessions: async () => ({ ok: true, sessions: [] }),
    send: () => reply.promise
  })
  await chat.open(1)
  const sending = chat.send('测试')
  await chat.open(2)
  reply.resolve({ ok: true, messages: [message(3, 1)], model: null, usage: null })
  await sending
  assert.equal(chat.currentId.value, 2)
  assert.deepEqual(chat.messages.value, [message(2, 2)])
})
