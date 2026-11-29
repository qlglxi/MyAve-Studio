import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  LIMITS,
  buildCharacterCard,
  clampTemperature,
  collectExtraFields,
  parseCharacterFile,
  sanitizeColor,
  sanitizeSlug,
  suggestSlug,
  validateCharacterDraft
} from '../characters'
import type { CharacterRecord } from '../characters'

/**
 * 角色卡的自检（P4-T04 表单校验 / P4-T06 导入导出）。
 *
 * 重点钉两件事：
 *   1. **每个错误都带字段名**（任务书 forbidden：不许笼统的「输入有误」）；
 *   2. **常见别名认得出、未知字段不丢**（往返一致）。
 */

const good = {
  name: '测试角色',
  slug: 'test-char',
  persona: '你是测试角色，说话简短。',
  greeting: '你好。',
  exampleDialogue: '[{"user":"在吗","assistant":"在。"}]',
  band: 'mygo',
  color: '#FF8899',
  temperature: 0.8
}

test('合法输入：校验通过并规范化字段', () => {
  const result = validateCharacterDraft(good)
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.value.name, '测试角色')
  assert.equal(result.value.band, 'mygo')
  assert.equal(result.value.color, '#FF8899')
  assert.equal(result.value.temperature, 0.8)
})

test('每个错误都带字段名：name / persona / slug / band / color / greeting', () => {
  const noName = validateCharacterDraft({ ...good, name: '' })
  assert.equal(noName.ok, false)
  if (!noName.ok) {
    assert.equal(noName.field, 'name')
    assert.ok(noName.error.length > 0)
  }

  const noPersona = validateCharacterDraft({ ...good, persona: '' })
  assert.equal(noPersona.ok, false)
  if (!noPersona.ok) assert.equal(noPersona.field, 'persona')

  const longPersona = validateCharacterDraft({ ...good, persona: '长'.repeat(LIMITS.persona + 1) })
  assert.equal(longPersona.ok, false)
  if (!longPersona.ok) assert.equal(longPersona.field, 'persona')

  const badSlug = validateCharacterDraft({ ...good, slug: '带中文的 slug' })
  assert.equal(badSlug.ok, false)
  if (!badSlug.ok) assert.equal(badSlug.field, 'slug')

  const badBand = validateCharacterDraft({ ...good, band: 'other' })
  assert.equal(badBand.ok, false)
  if (!badBand.ok) assert.equal(badBand.field, 'band')

  const badColor = validateCharacterDraft({ ...good, color: 'red' })
  assert.equal(badColor.ok, false)
  if (!badColor.ok) assert.equal(badColor.field, 'color')

  const longGreeting = validateCharacterDraft({ ...good, greeting: '嗯'.repeat(LIMITS.greeting + 1) })
  assert.equal(longGreeting.ok, false)
  if (!longGreeting.ok) assert.equal(longGreeting.field, 'greeting')
})

test('兼容常见别名：char_name / description / first_mes / mes_example', () => {
  const result = validateCharacterDraft({
    char_name: '别名角色',
    description: '这是 description 当人设',
    first_mes: '开场白从这里来',
    mes_example: '示例对话',
    temp: 1.2
  })
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.value.name, '别名角色')
  assert.equal(result.value.persona, '这是 description 当人设')
  assert.equal(result.value.greeting, '开场白从这里来')
  assert.equal(result.value.exampleDialogue, '示例对话')
  assert.equal(result.value.temperature, 1.2)
})

test('未知字段收集：认得的键不算 extra，认不得的原样留着', () => {
  const extra = collectExtraFields({ name: 'x', persona: 'y', favourite_food: '抹茶', vendor_tag: { a: 1 } })
  assert.deepEqual(Object.keys(extra).sort(), ['favourite_food', 'vendor_tag'])
})

test('导出再导入：往返一致，未知字段不丢', () => {
  const record: CharacterRecord = {
    id: 42,
    slug: 'round-trip',
    name: '往返角色',
    nameEn: 'Round Trip',
    band: 'avemujica',
    color: '#123456',
    persona: '往返测试',
    greeting: '回程',
    exampleDialogue: null,
    temperature: 0.55,
    isDefault: false,
    extra: { favourite_food: '抹茶' }
  }
  const card = buildCharacterCard(record)
  assert.equal(card._format, 'myave-character-card')
  assert.equal(card.slug, 'round-trip')
  assert.equal(card.extra?.favourite_food, '抹茶')
  // 铺平一份：别的软件也能看见
  assert.equal((card as unknown as Record<string, unknown>).favourite_food, '抹茶')

  const back = validateCharacterDraft(card)
  assert.equal(back.ok, true)
  if (!back.ok) return
  assert.equal(back.value.name, '往返角色')
  assert.equal(back.value.band, 'avemujica')
  assert.equal(back.value.color, '#123456')
  assert.equal(back.value.temperature, 0.55)

  const extraAgain = collectExtraFields(card as unknown as Record<string, unknown>)
  assert.equal(extraAgain.favourite_food, '抹茶', '再次导入时这个字段还能被认出来是"额外的"')
})

test('解析文件：单卡 / 数组 / {characters:[...]} / {data:{...}} 都认，坏 JSON 报错', () => {
  assert.equal(parseCharacterFile('{bad json').ok, false)
  const single = parseCharacterFile(JSON.stringify(good))
  assert.equal(single.ok, true)
  if (single.ok) assert.equal(single.cards.length, 1)

  const array = parseCharacterFile(JSON.stringify([good, good]))
  assert.equal(array.ok, true)
  if (array.ok) assert.equal(array.cards.length, 2)

  const wrapped = parseCharacterFile(JSON.stringify({ characters: [good] }))
  assert.equal(wrapped.ok, true)
  if (wrapped.ok) assert.equal(wrapped.cards.length, 1)

  const dataWrapped = parseCharacterFile(JSON.stringify({ data: good }))
  assert.equal(dataWrapped.ok, true)
  if (dataWrapped.ok) assert.equal(dataWrapped.cards.length, 1)
})

test('小工具：slug / 颜色 / 温度 / slug 去重', () => {
  assert.equal(sanitizeSlug('anon'), 'anon')
  assert.equal(sanitizeSlug('Anon-2'), 'anon-2')
  assert.equal(sanitizeSlug('高松灯'), null)
  assert.equal(sanitizeSlug('a'), null, '太短不认')

  assert.equal(sanitizeColor('#ff8899'), '#FF8899')
  assert.equal(sanitizeColor('red'), null)

  assert.equal(clampTemperature(3), 2)
  assert.equal(clampTemperature(-1), 0)
  assert.equal(clampTemperature('0.333'), 0.33)
  assert.equal(clampTemperature('abc'), 0.8)

  assert.equal(suggestSlug('Kira Kira', []), 'kira-kira')
  assert.equal(suggestSlug('Kira Kira', ['kira-kira']), 'kira-kira-2')
  assert.equal(suggestSlug('高松灯', []), 'custom')
})
