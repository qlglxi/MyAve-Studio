import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_STICKER_PACKS,
  MAX_STICKERS_PER_MESSAGE,
  STICKER_LIMITS,
  buildStickerPrompt,
  extractStickerIds,
  isStickerOnly,
  packFor,
  parseStickerMessage,
  resolveSticker,
  sanitizeStickerId,
  sanitizeStickerPacks
} from '../stickers'

/**
 * 表情包的自检。
 *
 * 钉住四件事：
 *   1. 词法只认 `[sticker:id]`，普通方括号文本不能被误判；
 *   2. 一条消息里的贴图有上限（防刷屏），重复 id 只算一次；
 *   3. 提示词只发当前角色那套的 id —— 免得爱音发祥子的图；
 *   4. 没有配图包的支撑也不崩：认不出来就退化成没有。
 */

test('解析：文字 + 贴图混排，片段保序', () => {
  const segments = parseStickerMessage('今天好累[sticker:anon-wait]真的')
  assert.deepEqual(segments, [
    { kind: 'text', text: '今天好累' },
    { kind: 'sticker', id: 'anon-wait' },
    { kind: 'text', text: '真的' }
  ])
})

test('解析：纯贴图与前后空白', () => {
  const segments = parseStickerMessage('  [sticker:ok]  ')
  assert.deepEqual(segments, [{ kind: 'sticker', id: 'ok' }])
  assert.equal(isStickerOnly('  [sticker:ok]  '), true)
  assert.equal(isStickerOnly('[sticker:ok] 还有话'), false)
  assert.equal(isStickerOnly('只是文字'), false)
})

test('解析：普通方括号文本不被误判', () => {
  assert.deepEqual(parseStickerMessage('她说[笑]了一下'), [{ kind: 'text', text: '她说[笑]了一下' }])
  assert.deepEqual(parseStickerMessage('[sticker:BAD ID]'), [{ kind: 'text', text: '[sticker:BAD ID]' }])
})

test('解析：一条消息最多认三张，重复 id 只算一次', () => {
  const many = Array.from({ length: 6 }, () => '[sticker:ok]').join('')
  assert.equal(extractStickerIds(many).length, 1)
  assert.equal(MAX_STICKERS_PER_MESSAGE, 3)

  const mixed = '[sticker:a1][sticker:a2][sticker:a3][sticker:a4]'
  assert.deepEqual(extractStickerIds(mixed), ['a1', 'a2', 'a3'])
})

test('查找：按角色取包，认不出退回 common，都没有就空', () => {
  const anon = packFor(DEFAULT_STICKER_PACKS, 'anon')
  assert.equal(anon?.slug, 'anon')

  const unknown = packFor(DEFAULT_STICKER_PACKS, 'nobody')
  assert.equal(unknown?.slug, 'common')

  assert.equal(packFor([{ slug: 'common', name: 'c', items: [] }], 'anon')?.slug, 'common')

  const sticker = resolveSticker(DEFAULT_STICKER_PACKS, 'anon-happy')
  assert.equal(sticker?.label, '嘿嘿')
  assert.equal(resolveSticker(DEFAULT_STICKER_PACKS, 'nope'), null)
})

test('提示词：只报当前角色那套的 id，且写清写法与上限', () => {
  const text = buildStickerPrompt(DEFAULT_STICKER_PACKS, 'anon')
  assert.ok(text.includes('【表情包】'))
  assert.ok(text.includes('[sticker:anon-happy]'))
  assert.ok(text.includes(`最多 ${MAX_STICKERS_PER_MESSAGE} 张`))
  // 不许串台：祥子的图不该出现在爱音的清单里
  assert.ok(!text.includes('sakiko-'))

  const none = buildStickerPrompt([], 'anon')
  assert.equal(none, '')
})

test('数据：默认包覆盖十个角色，id 唯一、标签不超长', () => {
  const slugs = DEFAULT_STICKER_PACKS.map((pack) => pack.slug)
  for (const slug of ['common', 'tomori', 'anon', 'rana', 'soyo', 'taki', 'sakiko', 'mutsumi', 'uika', 'umiri', 'nyamu']) {
    assert.ok(slugs.includes(slug), `缺 ${slug} 的贴图包`)
  }
  const ids = DEFAULT_STICKER_PACKS.flatMap((pack) => pack.items.map((item) => item.id))
  assert.equal(new Set(ids).size, ids.length)
  for (const pack of DEFAULT_STICKER_PACKS) {
    assert.ok(pack.items.length > 0)
    for (const item of pack.items) {
      assert.ok(item.label.length <= STICKER_LIMITS.label, `${item.id} 标签太长`)
      assert.equal(sanitizeStickerId(item.id), item.id)
    }
  }
})

test('容错：坏 id 与空包被丢掉，整体不报错', () => {
  assert.equal(sanitizeStickerId('Bad Id'), null)
  assert.equal(sanitizeStickerId('ok-id'), 'ok-id')

  const packs = sanitizeStickerPacks([
    { slug: 'mine', name: '我的', items: [{ id: '坏 id', label: 'x' }, { id: 'good', label: '好', color: 'gold' }] },
    { slug: 'empty', items: [] },
    'garbage'
  ])
  assert.equal(packs.length, 1)
  assert.equal(packs[0].slug, 'mine')
  assert.deepEqual(packs[0].items, [{ id: 'good', label: '好', color: 'gold' }])

  assert.ok(sanitizeStickerPacks(null).length >= 11)
})
