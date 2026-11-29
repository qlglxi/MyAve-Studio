import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_WORLDBOOK,
  DEFAULT_WORLDBOOK_IDS,
  MAX_WORLDBOOK_TOKENS,
  WORLDBOOK_LIMITS,
  buildWorldbookBlock,
  coerceWorldbook,
  matchWorldbook,
  sanitizeKeys,
  validateWorldbookBook,
  validateWorldbookEntry
} from '../worldbook'
import type { WorldbookEntry } from '../worldbook'
import { estimateTokens } from '../tokens'

/**
 * 世界书的纯逻辑自检。
 *
 * 钉住四件事：
 *   1. 校验错误精确到字段（`entries[2].content` 这种），因为界面要把红字贴到对应输入框；
 *   2. 常驻全上、触发只认命中；排序按 order 升序，且**稳定**；
 *   3. 有预算就不许超：装不下的整条丢进 dropped，绝不截半句话；
 *   4. 默认背景自带 6 条，坏数据不拖垮聊天（coerce 退回默认）。
 */

const entry = (patch: Partial<WorldbookEntry>): WorldbookEntry => ({
  id: 'x',
  name: '条目',
  keys: [],
  content: '正文',
  mode: 'selective',
  order: 100,
  enabled: true,
  ...patch
})

test('校验：字段错误要指到具体那一条的哪个字段', () => {
  const bad = validateWorldbookEntry({ id: 'ok', name: '有名字', content: '', mode: 'selective', keys: ['a'] }, 2)
  assert.equal(bad.ok, false)
  if (bad.ok) return
  assert.equal(bad.field, 'entries[2].content')

  const noKey = validateWorldbookEntry({ id: 'ok', name: '有名字', content: '正文', mode: 'selective', keys: [] }, 0)
  assert.equal(noKey.ok, false)
  if (noKey.ok) return
  assert.equal(noKey.field, 'entries[0].keys')

  const badId = validateWorldbookEntry({ id: 'Bad Id!', name: 'n', content: 'c', mode: 'constant' }, 0)
  assert.equal(badId.ok, false)
  if (badId.ok) return
  assert.equal(badId.field, 'entries[0].id')
})

test('校验：常驻条目不需要触发词，selective 必须有', () => {
  const constant = validateWorldbookEntry({ id: 'world-base', name: '底座', content: '正文', mode: 'constant' }, 0)
  assert.equal(constant.ok, true)
  if (!constant.ok) return
  assert.deepEqual(constant.value.keys, [])
  assert.equal(constant.value.order, 100)
  assert.equal(constant.value.enabled, true)
})

test('校验：整本书不许 id 重复，条目数也不许超上限', () => {
  const dup = validateWorldbookBook([
    { id: 'same', name: 'a', content: 'c', mode: 'constant' },
    { id: 'same', name: 'b', content: 'c', mode: 'constant' }
  ])
  assert.equal(dup.ok, false)
  if (dup.ok) return
  assert.equal(dup.field, 'entries[1].id')

  const many = Array.from({ length: WORLDBOOK_LIMITS.entries + 1 }, (_v, index) => ({
    id: `e${index}`,
    name: 'n',
    content: 'c',
    mode: 'constant'
  }))
  const over = validateWorldbookBook(many)
  assert.equal(over.ok, false)
  if (over.ok) return
  assert.equal(over.field, 'entries')
})

test('触发词：去空白、去重（不区分大小写）、单条截到上限', () => {
  assert.deepEqual(sanitizeKeys([' RiNG ', 'ring', '', 'CRYCHIC', 7, '名'.repeat(40)]), [
    'RiNG',
    'CRYCHIC',
    '名'.repeat(WORLDBOOK_LIMITS.keyLength)
  ])
})

test('命中：常驻全上，selective 只认命中，按 order 升序且稳定', () => {
  const entries = [
    entry({ id: 'b', order: 20, keys: ['RiNG'] }),
    entry({ id: 'a', order: 10, keys: ['CRYCHIC'] }),
    entry({ id: 'base', order: 5, mode: 'constant' }),
    entry({ id: 'off', order: 1, mode: 'constant', enabled: false })
  ]
  const hits = matchWorldbook(entries, ['今天在 RiNG 练习，聊到 crychic 了'])
  assert.deepEqual(
    hits.map((hit) => hit.entry.id),
    ['base', 'a', 'b']
  )
  assert.equal(hits[0].reason, '常驻')
  assert.equal(hits[2].reason, '命中「RiNG」')
})

test('命中：命中不了的条目一条都不上', () => {
  const hits = matchWorldbook([entry({ id: 'z', keys: ['Ave Mujica'] })], ['今天吃咖喱'])
  assert.equal(hits.length, 0)
})

test('预算：装不下的整条丢进 dropped，不截断', () => {
  const long = 'あ'.repeat(400)
  const entries = [entry({ id: 'big', order: 10, mode: 'constant', content: long })]
  const block = buildWorldbookBlock(entries, [], 100)
  assert.deepEqual(block.used, [])
  assert.equal(block.dropped.length, 1)
  assert.equal(block.tokens, 0)
  assert.equal(block.constantText, '')

  const fits = buildWorldbookBlock(entries, [], MAX_WORLDBOOK_TOKENS)
  assert.deepEqual(fits.used, ['big'])
  assert.equal(fits.dropped.length, 0)
  assert.ok(fits.tokens <= MAX_WORLDBOOK_TOKENS)
})

test('预算：常驻优先于触发条目（背景先装，触发让位）', () => {
  const entries = [
    entry({ id: 'late', order: 900, keys: ['RiNG'], content: 'あ'.repeat(80) }),
    entry({ id: 'base', order: 10, mode: 'constant', content: 'あ'.repeat(80) })
  ]
  const block = buildWorldbookBlock(entries, ['RiNG'], 100)
  assert.deepEqual(block.used, ['base'])
  assert.equal(block.dropped.length, 1)
})

test('拼装：常驻与触发分段输出，且各自的 title 前缀在', () => {
  const block = buildWorldbookBlock(
    [
      entry({ id: 'base', order: 10, mode: 'constant', name: '世界 · 底座', content: '现代日本。' }),
      entry({ id: 'mygo', order: 30, keys: ['MyGO'], name: 'MyGO!!!!! · 编制', content: '五个人。' })
    ],
    ['MyGO 最近怎么样']
  )
  assert.equal(block.constantText, '【世界 · 底座】现代日本。')
  assert.equal(block.triggeredText, '【MyGO!!!!! · 编制】五个人。')
  assert.deepEqual(block.used, ['base', 'mygo'])
})

test('默认背景：自带六条、id 不重复、有一条常驻、字数在预算内', () => {
  assert.equal(DEFAULT_WORLDBOOK.length, 6)
  assert.equal(new Set(DEFAULT_WORLDBOOK_IDS).size, 6)
  assert.ok(DEFAULT_WORLDBOOK.some((item) => item.mode === 'constant'))
  const total = DEFAULT_WORLDBOOK.map((item) => estimateTokens(`【${item.name}】${item.content}`)).reduce(
    (sum, value) => sum + value,
    0
  )
  assert.ok(total <= MAX_WORLDBOOK_TOKENS, `默认背景 ${total} token，超了 ${MAX_WORLDBOOK_TOKENS}`)
})

test('容错：坏数据退回默认背景，不让聊天停摆', () => {
  assert.equal(coerceWorldbook(null).length, 6)
  assert.equal(coerceWorldbook([{ id: '坏 id' }]).length, 6)
  const ok = coerceWorldbook([{ id: 'mine', name: '我的', content: '正文', mode: 'constant' }])
  assert.deepEqual(
    ok.map((item) => item.id),
    ['mine']
  )
})
