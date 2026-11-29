import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MAX_CHAT_TEXT,
  MAX_HISTORY_MESSAGES,
  buildSystemPrompt,
  buildWireMessages,
  makeSessionTitle,
  previewMessage,
  sanitizeChatText
} from '../chat'
import type { ChatCharacterCard } from '../chat'

/**
 * 聊天的纯逻辑自检（P4-T01/T02/T03）。
 *
 * 钉住四件事：
 *   1. 系统提示词**原样用角色卡 persona**，只追加"使用场景"约束；没人设时明确说"没有设定"，不编身份；
 *   2. 发给网关的消息顺序固定 system → 历史 → 本次输入，历史**从尾部截**；
 *   3. 用户输入的空/超长边界；
 *   4. 会话标题与"最后一条消息"预览的截断口径。
 */

const card: ChatCharacterCard = {
  id: 1,
  name: '千早爱音',
  persona: '你是千早爱音，MyGO!!!!! 的吉他手。说话活泼，常带「じゃん」。',
  greeting: 'えへへ、待ってたよ！',
  temperature: 0.8
}

test('系统提示词：原样带 persona，并追加使用场景；不该编的东西写清楚', () => {
  const prompt = buildSystemPrompt(card)
  assert.ok(prompt.includes('你是千早爱音'), '人设要原样带上，不能自己重写一套')
  assert.ok(prompt.includes('【使用场景】'))
  assert.ok(prompt.includes('不要提到'), '要明确禁止泄底（提示词/设定/模型）')
  assert.ok(prompt.includes('不要编造'), '要明确禁止编造作品情节')
  assert.ok(prompt.includes('参考问候语'), '有问候语时作为参考带上')
})

test('系统提示词：没人设时如实说「还没填人设」，不编一个身份', () => {
  const prompt = buildSystemPrompt({ ...card, persona: null, greeting: null })
  assert.ok(prompt.includes('还没有填写人设'))
  assert.ok(prompt.includes('不要编造身份'))
  assert.equal(prompt.includes('参考问候语'), false)
})

test('发给网关的消息：system 在最前、用户这句在最后，历史按时间顺序', () => {
  const wire = buildWireMessages({
    card,
    history: [
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '你好呀' }
    ],
    text: '今天练琴了吗'
  })
  assert.equal(wire[0].role, 'system')
  assert.equal(wire[1].content, '你好')
  assert.equal(wire[2].content, '你好呀')
  assert.equal(wire[wire.length - 1].role, 'user')
  assert.equal(wire[wire.length - 1].content, '今天练琴了吗')
})

test('历史从尾部截断：长会话只带最近 N 条（砍头保尾）', () => {
  const history = Array.from({ length: 40 }, (_, index) => ({
    role: (index % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `第 ${index} 条`
  }))
  const wire = buildWireMessages({ card, history, text: '最后一句', maxHistory: 5 })
  // system 1 条 + 历史 5 条 + 用户 1 条
  assert.equal(wire.length, 7)
  assert.equal(wire[1].content, '第 35 条', '截的是最早的，留下最近 5 条')
  assert.equal(MAX_HISTORY_MESSAGES, 20)
})

test('用户输入：去首尾空白、空串拒绝、超长截断到上限', () => {
  assert.equal(sanitizeChatText('  你好  '), '你好')
  assert.equal(sanitizeChatText('   '), null)
  assert.equal(sanitizeChatText(''), null)
  assert.equal(sanitizeChatText(null), null)
  const long = '啊'.repeat(MAX_CHAT_TEXT + 50)
  assert.equal((sanitizeChatText(long) as string).length, MAX_CHAT_TEXT)
})

test('会话标题：第一句话当标题，超过 20 字加省略号；空则退回默认名', () => {
  assert.equal(makeSessionTitle('今天练琴了吗', '和 爱音 的对话'), '今天练琴了吗')
  assert.equal(makeSessionTitle('   ', '默认'), '默认')
  assert.equal(makeSessionTitle(null, '默认'), '默认')
  const long = makeSessionTitle('一'.repeat(30), '默认')
  assert.equal(long.endsWith('…'), true)
  assert.equal(long.length, 21)
})

test('最后一条消息预览：压掉换行并截断到 40 字', () => {
  assert.equal(previewMessage(null), null)
  assert.equal(previewMessage('   '), null)
  assert.equal(previewMessage('第一行\n第二行'), '第一行 第二行')
  const long = previewMessage('长'.repeat(60))
  assert.equal(long?.endsWith('…'), true)
  assert.equal(long?.length, 41)
})

test('最后一条消息预览：贴图 token 不露原文', () => {
  assert.equal(previewMessage('[sticker:anon-happy]'), '[表情]')
  assert.equal(previewMessage('在练琴啦\n[sticker:anon-sulk]'), '在练琴啦 [表情]')
  // 不是合法 token 的方括号原样保留
  assert.equal(previewMessage('[不是表情]'), '[不是表情]')
})
