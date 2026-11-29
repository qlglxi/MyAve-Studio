import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findSpans, ftsExpression, likePattern, snippet, splitTerms } from '../lines'

/**
 * 台词检索的**纯逻辑**部分（不碰数据库，所以能在普通 node 里跑）。
 *
 * 语义照 `db/search.py`（Python 侧是真相源）：切词 → FTS5 短语表达式 / LIKE 模式 →
 * 命中区间合并 → 片段截取。数据库那一半（SQL 与降级路径）由 fk-probe 用真库验。
 */

test('切词：按空白分开，去包裹引号，忽略空词', () => {
  assert.deepEqual(splitTerms('春日影'), ['春日影'])
  assert.deepEqual(splitTerms('  春日影   灯 '), ['春日影', '灯'])
  assert.deepEqual(splitTerms('"春日影"'), ['春日影'])
  assert.deepEqual(splitTerms('春日影　灯'), ['春日影', '灯'], '全角空格也要当分隔符')
  assert.deepEqual(splitTerms('   '), [])
  assert.deepEqual(splitTerms(''), [])
})

test('FTS 表达式：每个词各自加引号成短语，双引号转义（用户随便打符号也不炸语法）', () => {
  assert.equal(ftsExpression(['春日影']), '"春日影"')
  assert.equal(ftsExpression(['春日影', '灯']), '"春日影" "灯"')
  assert.equal(ftsExpression(['a"b']), '"a""b"')
})

test('LIKE 模式：包 % 且转义 % _ 反斜杠（否则用户打 % 会匹配全表）', () => {
  assert.equal(likePattern('春日'), '%春日%')
  assert.equal(likePattern('100%'), '%100\\%%')
  assert.equal(likePattern('a_b'), '%a\\_b%')
  assert.equal(likePattern('c\\d'), '%c\\\\d%')
})

test('命中区间：大小写不敏感、同一词多次出现都要、重叠区间合并', () => {
  assert.deepEqual(findSpans('春日影很好听', ['春日影']), [[0, 3]])
  assert.deepEqual(findSpans('灯和灯都在', ['灯']), [[0, 1], [2, 3]])
  assert.deepEqual(findSpans('AB ab', ['ab']), [[0, 2], [3, 5]], '大小写不敏感')
  assert.deepEqual(findSpans('aaaa', ['aa']), [[0, 4]], '重叠要合并成一段')
  assert.deepEqual(findSpans('', ['灯']), [])
  assert.deepEqual(findSpans('没有命中', ['灯']), [])
})

test('片段截取：命中词前后各留一段，两端按需加省略号，换行抹平', () => {
  const text = '前面很长的一段铺垫内容'.repeat(3) + '春日影' + '后面很长的一段收尾内容'.repeat(3)
  const result = snippet(text, findSpans(text, ['春日影']), 5)
  assert.ok(result.includes('春日影'), '片段里必须含命中词')
  assert.ok(result.startsWith('…') && result.endsWith('…'), '两端被截断要加省略号')
  assert.ok(result.length < text.length)

  assert.equal(snippet('短句', [], 30), '短句', '没有命中就给开头一小段')
  assert.equal(snippet('第一行\n第二行', findSpans('第一行\n第二行', ['第二行']), 30).includes('\n'), false, '换行要抹平')
  assert.equal(snippet('', []), '')
})
