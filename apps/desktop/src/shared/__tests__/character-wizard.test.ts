import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  INSPIRATIONS,
  INSPIRATION_KEYS,
  WIZARD_STEPS,
  buildAiDraftPrompt,
  canLeaveStep,
  draftToPersona,
  emptyDraft,
  nextStepIndex,
  prevStepIndex
} from '../character-wizard'

/**
 * 角色制造站（P4-T05）的向导契约。
 *
 * 钉住两件任务书要求：
 *   · 七步顺序与说明书一致，且只有「名字 / 人设」两步拦人（其余能跳过）；
 *   · AI 提示词里明确写"不许引用已有作品台词"—— 这是二创工具，不该生搬原作。
 */

test('七步顺序与说明书一致', () => {
  assert.deepEqual(
    WIZARD_STEPS.map((step) => step.key),
    ['name', 'avatar', 'persona', 'tone', 'greeting', 'exampleDialogue', 'temperature']
  )
  // 头像那步必须是"可跳过"的（主人要求留空）
  const avatar = WIZARD_STEPS.find((step) => step.key === 'avatar')
  assert.equal(avatar?.optional, true)
})

test('只有名字与人设是必填；其它步骤空着也能往下走', () => {
  const draft = emptyDraft()
  assert.equal(canLeaveStep(0, draft).ok, false, '名字空着不能走')
  draft.name = '小春'
  assert.equal(canLeaveStep(0, draft).ok, true)
  assert.equal(canLeaveStep(2, draft).ok, false, '人设空着不能走')
  draft.persona = '一个爱迟到的鼓手'
  assert.equal(canLeaveStep(2, draft).ok, true)

  for (const index of [1, 3, 4, 5, 6]) {
    assert.equal(canLeaveStep(index, draft).ok, true, `第 ${index + 1} 步应该能跳过`)
  }
})

test('名字超长会被拦下并说清上限', () => {
  const draft = emptyDraft()
  draft.name = '长'.repeat(41)
  const result = canLeaveStep(0, draft)
  assert.equal(result.ok, false)
  if (!result.ok) assert.match(result.reason, /最多 40 字/)
})

test('下一步 / 上一步到头就停住，不循环', () => {
  assert.equal(nextStepIndex(0), 1)
  assert.equal(nextStepIndex(WIZARD_STEPS.length - 1), WIZARD_STEPS.length - 1)
  assert.equal(prevStepIndex(0), 0)
  assert.equal(prevStepIndex(3), 2)
  // 越界输入不该炸
  assert.equal(nextStepIndex(999), WIZARD_STEPS.length - 1)
  assert.equal(prevStepIndex(-5), 0)
})

test('语气拼进人设末尾：空语气不拼，有语气留一个空行', () => {
  const draft = emptyDraft()
  draft.persona = '她是鼓手。'
  assert.equal(draftToPersona(draft), '她是鼓手。')
  draft.tone = '句尾爱拖长音'
  assert.equal(draftToPersona(draft), '她是鼓手。\n\n说话风格：句尾爱拖长音')
})

test('随机灵感：四组都有内容，且都是原创短句（不含官方角色名）', () => {
  for (const key of INSPIRATION_KEYS) {
    assert.ok(INSPIRATIONS[key].length >= 3, `${key} 至少要有 3 条`)
    for (const item of INSPIRATIONS[key]) {
      assert.ok(item.trim().length > 0)
      assert.ok(!/千早爱音|丰川祥子|高松灯|长崎素世|要乐奈|椎名立希/.test(item), '不许把官方角色名写进灵感')
    }
  }
})

test('AI 提示词：带上名字与任务，并要求不引用已有作品台词', () => {
  const prompt = buildAiDraftPrompt({ field: 'persona', name: '小春', current: '' })
  assert.match(prompt.system, /不要引用任何已有作品里的台词/)
  assert.match(prompt.user, /小春/)
  assert.match(prompt.user, /人设/)

  const greeting = buildAiDraftPrompt({ field: 'greeting', name: '', current: '她是个鼓手' })
  assert.match(greeting.user, /这个角色/, '没填名字时用中性称呼')
  assert.match(greeting.user, /她是个鼓手/, '已有内容要带上，让 AI 顺着写')
  assert.match(greeting.user, /开场白/)
})
