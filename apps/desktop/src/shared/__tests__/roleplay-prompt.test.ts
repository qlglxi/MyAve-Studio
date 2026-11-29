import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildChatRules, buildRoleplayPrompt, buildSystemPrompt, buildWireMessages } from '../chat'
import type { ChatCharacterCard } from '../chat'
import { DEFAULT_STICKER_PACKS } from '../stickers'
import { DEFAULT_USER_PROFILE } from '../user-profile'
import { DEFAULT_WORLDBOOK } from '../worldbook'

/**
 * 角色扮演提示词的自检（P4-T08）。
 *
 * 钉住五件事：
 *   1. 五个模块按顺序合体：人设 → 世界书 → 用户设定 → 语料 → 表情包 → 聊天规矩 → 场景 → 问候语；
 *   2. **网友关系下不许写动作描写** —— 这条规矩必须真的出现在提示词里（否则等于没加）；
 *   3. 缺哪个模块就少写哪段（不写空标题，也不编内容）；
 *   4. 老路径 `buildSystemPrompt` 一个字都没动（旧单测仍然过）；
 *   5. `buildWireMessages` 给了 systemPrompt 就用它。
 */

const card: ChatCharacterCard = {
  id: 1,
  name: '千早爱音',
  persona: '你是千早爱音，MyGO!!!!! 的吉他手。说话活泼，常带「じゃん」。',
  greeting: 'えへへ、待ってたよ！',
  temperature: 0.8
}

test('合体：五个模块都在，顺序也对', () => {
  const prompt = buildRoleplayPrompt({
    card,
    slug: 'anon',
    profile: DEFAULT_USER_PROFILE,
    worldbook: DEFAULT_WORLDBOOK,
    scanTexts: ['今天在 RiNG 练习'],
    voice: { samples: ['我是千早爱音', '希望大家愿意和我当朋友'], total: 1236 },
    stickerPacks: DEFAULT_STICKER_PACKS
  })

  const order = ['你是千早爱音', '【世界设定】', '【关于对面这个人', '【说话的感觉 · 台词样本】', '【表情包】', '【聊天规矩】', '【使用场景】', '【参考问候语】']
  let last = -1
  for (const marker of order) {
    const at = prompt.indexOf(marker)
    assert.ok(at >= 0, `缺了「${marker}」`)
    assert.ok(at > last, `「${marker}」的位置不对（模块顺序乱了）`)
    last = at
  }
})

test('网友关系：禁动作描写这条规矩必须真的写进提示词', () => {
  const prompt = buildRoleplayPrompt({ card, slug: 'anon', profile: DEFAULT_USER_PROFILE })
  assert.ok(prompt.includes('不要写动作、表情、神态、环境'))
  assert.ok(prompt.includes('不写括号旁白'))
  assert.ok(prompt.includes('从来没在线下见过面'))
  assert.ok(prompt.includes('不要替对方说话'))
})

test('世界书：常驻进「世界设定」，命中进「这会儿聊到的设定」', () => {
  const prompt = buildRoleplayPrompt({
    card,
    profile: DEFAULT_USER_PROFILE,
    worldbook: DEFAULT_WORLDBOOK,
    scanTexts: ['CRYCHIC 那件事你还记得吗']
  })
  assert.ok(prompt.includes('【世界设定】'))
  assert.ok(prompt.includes('【世界 · 底座】'))
  assert.ok(prompt.includes('【这会儿聊到的设定】'))
  assert.ok(prompt.includes('【CRYCHIC · 旧事】'))
  assert.ok(!prompt.includes('【Ave Mujica · 假面】'))
})

test('语料：给了样本就列出来，并明说「只看语气、不要照抄」', () => {
  const prompt = buildRoleplayPrompt({
    card,
    voice: { samples: ['石头', '   ', '我是千早爱音'], total: 1236 }
  })
  assert.ok(prompt.includes('· 石头'))
  assert.ok(prompt.includes('· 我是千早爱音'))
  assert.ok(prompt.includes('不要照抄'))
  assert.ok(!prompt.includes('· \n'))
})

test('缺模块：什么都没给时退化成人设 + 规矩 + 场景', () => {
  const prompt = buildRoleplayPrompt({ card })
  assert.ok(prompt.includes('你是千早爱音'))
  assert.ok(prompt.includes('【聊天规矩】'))
  assert.ok(prompt.includes('【使用场景】'))
  assert.ok(prompt.includes('【参考问候语】'))
  assert.ok(!prompt.includes('【世界设定】'))
  assert.ok(!prompt.includes('【关于对面这个人'))
  assert.ok(!prompt.includes('【说话的感觉'))
  assert.ok(!prompt.includes('【表情包】'))
})

test('没人设：仍然说清「没有设定」，不编身份', () => {
  const prompt = buildRoleplayPrompt({
    card: { id: 2, name: '某人', persona: null, greeting: null, temperature: 0.8 }
  })
  assert.ok(prompt.includes('还没有填写人设'))
  assert.ok(prompt.includes('不要编造身份'))
  assert.ok(!prompt.includes('【参考问候语】'))
})

test('老路径没被动：buildSystemPrompt 仍然只拼人设 + 场景 + 问候语', () => {
  const prompt = buildSystemPrompt(card)
  assert.ok(prompt.includes('你是千早爱音'))
  assert.ok(prompt.includes('【使用场景】'))
  assert.ok(!prompt.includes('【聊天规矩】'))
  assert.ok(!prompt.includes('【世界设定】'))
})

test('规矩本身：一段话，说清不写动作、不出戏、不复述', () => {
  const rules = buildChatRules()
  assert.ok(rules.includes('【聊天规矩】'))
  assert.ok(rules.includes('聊天软件里发消息'))
  assert.ok(rules.includes('不要长段落'))
  assert.ok(rules.includes('不要复述'))
})

test('组装：给了 systemPrompt 就用它当 system 消息', () => {
  const systemPrompt = buildRoleplayPrompt({ card, profile: DEFAULT_USER_PROFILE })
  const wire = buildWireMessages({
    card,
    history: [{ role: 'user', content: '在吗' }],
    text: '今天好累',
    systemPrompt
  })
  assert.equal(wire[0].role, 'system')
  assert.equal(wire[0].content, systemPrompt)
  assert.deepEqual(
    wire.map((item) => item.role),
    ['system', 'user', 'user']
  )

  const legacy = buildWireMessages({ card, history: [], text: '你好' })
  assert.equal(legacy[0].content, buildSystemPrompt(card))
})
