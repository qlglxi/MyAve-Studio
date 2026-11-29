/**
 * 台词检索参数校验自检（P3-T02 界面半 · step 1 的跨进程契约）
 *
 * 这一份只测**纯逻辑**（不碰数据库、不碰 electron）：渲染层递来的条件必须在主进程入口
 * 被当成不可信输入验一遍。下面每条断言都盯着三件事：
 *   1. 不合法的条件必须被拒绝，且错误是给人看的一句话（不是异常、不是空字符串）；
 *   2. 合法条件必须原样（去两端空白后）透传，缺省值补齐；
 *   3. 夹带的东西（比如 runSql）不能跟着混进数据层。
 *
 * 跑法：npm test（scripts/run-tests.cjs 会收集 src/**\/__tests__/*.test.ts）
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  LINE_QUERY_MAX_LENGTH,
  LINE_SEARCH_DEFAULT_LIMIT,
  LINE_SEARCH_MAX_LIMIT,
  describeSeries,
  formatTimeline,
  validateLineSearchRequest
} from '../lines'
import type { NormalizedLineSearchRequest } from '../lines'

/** 断言被拒，并且错误文案里带着给主人看的关键意思 */
function reject(input: unknown, fragment: string): string {
  const parsed = validateLineSearchRequest(input)
  if (parsed.ok) assert.fail(`本该拒绝：${String(JSON.stringify(input))}`)
  assert.ok(
    parsed.error.includes(fragment),
    `错误文案应包含「${fragment}」，实际是「${parsed.error}」`
  )
  return parsed.error
}

/** 窄化成功分支（失败直接让测试红） */
function accept(input: unknown): NormalizedLineSearchRequest {
  const parsed = validateLineSearchRequest(input)
  if (!parsed.ok) assert.fail(`本该通过：${String(JSON.stringify(input))}（${parsed.error}）`)
  return parsed.value
}

test('正常请求：关键词去两端空白，筛选与分页原样透传', () => {
  assert.deepEqual(
    accept({ query: '  春日影  ', series: 'mygo', episodeNo: 3, characterId: 2, limit: 50, offset: 100 }),
    {
      query: '春日影',
      series: 'mygo',
      episodeNo: 3,
      characterId: 2,
      limit: 50,
      offset: 100
    }
  )
})

test('缺省值：只给关键词时，季 / 集 / 角色都是"不限"，每页 20 条、从第 0 条起', () => {
  assert.deepEqual(accept({ query: '灯' }), {
    query: '灯',
    series: null,
    episodeNo: null,
    characterId: null,
    limit: LINE_SEARCH_DEFAULT_LIMIT,
    offset: 0
  })
  assert.equal(LINE_SEARCH_DEFAULT_LIMIT, 20)
})

test('超长关键词：200 字可以，201 字拒绝并说清上限', () => {
  assert.equal(accept({ query: '字'.repeat(LINE_QUERY_MAX_LENGTH) }).query.length, LINE_QUERY_MAX_LENGTH)
  const message = reject({ query: '字'.repeat(LINE_QUERY_MAX_LENGTH + 1) }, String(LINE_QUERY_MAX_LENGTH))
  assert.ok(message.includes('太长'), '要明确说是"太长了"')
})

test('每页条数：1 和 200 可用；0 / 201 / 小数 / 字符串一律拒绝', () => {
  assert.equal(accept({ query: '灯', limit: 1 }).limit, 1)
  assert.equal(accept({ query: '灯', limit: LINE_SEARCH_MAX_LIMIT }).limit, LINE_SEARCH_MAX_LIMIT)
  for (const bad of [0, LINE_SEARCH_MAX_LIMIT + 1, -5, 2.5, '20', Number.NaN]) {
    reject({ query: '灯', limit: bad }, '每页条数')
  }
})

test('翻页位置：0 与正整数可用；负数 / 小数 / 字符串拒绝', () => {
  assert.equal(accept({ query: '灯', offset: 0 }).offset, 0)
  assert.equal(accept({ query: '灯', offset: 40 }).offset, 40)
  for (const bad of [-1, -100, 1.5, '0']) {
    reject({ query: '灯', offset: bad }, '翻页位置')
  }
})

test('季：只认 episodes 表里真实存的两个值；S1 / 大写 / 数字都拒绝，空串表示不限', () => {
  assert.equal(accept({ query: '灯', series: 'mygo' }).series, 'mygo')
  assert.equal(accept({ query: '灯', series: 'avemujica' }).series, 'avemujica')
  assert.equal(accept({ query: '灯', series: '' }).series, null)
  assert.equal(accept({ query: '灯', series: null }).series, null)
  for (const bad of ['S1', 's2', 'MYGO', 'mygo ', 1, true, {}]) {
    reject({ query: '灯', series: bad }, '季')
  }
})

test('集数：只认正整数；0 / 负数 / 小数 / 字符串 / NaN 拒绝', () => {
  assert.equal(accept({ query: '灯', episodeNo: 1 }).episodeNo, 1)
  assert.equal(accept({ query: '灯', episodeNo: 13 }).episodeNo, 13)
  assert.equal(accept({ query: '灯', episodeNo: null }).episodeNo, null)
  for (const bad of [0, -3, 2.5, '3', Number.NaN, Number.POSITIVE_INFINITY]) {
    reject({ query: '灯', episodeNo: bad }, '集数')
  }
})

test('角色编号：只认正整数；0 / 负数 / 小数 / 字符串 / 对象拒绝', () => {
  assert.equal(accept({ query: '灯', characterId: 7 }).characterId, 7)
  assert.equal(accept({ query: '灯', characterId: null }).characterId, null)
  for (const bad of [0, -1, 1.5, '2', {}, []]) {
    reject({ query: '灯', characterId: bad }, '角色编号')
  }
})

test('空关键词：空串 / 全空白 / 全角空格 / 缺字段 / 非文字都要拒绝（空查询不往下走）', () => {
  reject({ query: '' }, '要搜的词')
  reject({ query: '   ' }, '要搜的词')
  reject({ query: '\u3000\u3000' }, '要搜的词')
  reject({}, '关键词')
  reject({ query: null }, '关键词')
  reject({ query: 42 }, '关键词')
  reject({ query: ['春日影'] }, '关键词')
})

test('非对象输入：null / 列表 / 文字 / 数字都拒绝，并说清要的是结构化条件', () => {
  for (const bad of [null, undefined, [], ['query'], '春日影', 42, true]) {
    reject(bad, '检索条件')
  }
})

test('夹带的未知字段不会混进数据层（只取明确列出的几个）', () => {
  const value = accept({
    query: '灯',
    runSql: 'SELECT * FROM lines',
    table: 'lines',
    orderBy: 'bm25',
    path: 'D:/secret.txt'
  })
  assert.deepEqual(value, {
    query: '灯',
    series: null,
    episodeNo: null,
    characterId: null,
    limit: LINE_SEARCH_DEFAULT_LIMIT,
    offset: 0
  })
  assert.equal('runSql' in value, false, 'runSql 这类字段必须被丢掉')
  assert.equal('path' in value, false, '路径字段必须被丢掉')
})

test('时间轴：毫秒格式化成 mm:ss.s；拿不到或负数写 --:--（不编假时间）', () => {
  assert.equal(formatTimeline(0), '00:00.0')
  assert.equal(formatTimeline(754500), '12:34.5')
  assert.equal(formatTimeline(60000), '01:00.0')
  assert.equal(formatTimeline(50), '00:00.1')
  assert.equal(formatTimeline(null), '--:--')
  assert.equal(formatTimeline(undefined), '--:--')
  assert.equal(formatTimeline(-1), '--:--')
})

test('季名显示：认得的两季给 S1 / S2 写法，认不得就如实说认不得', () => {
  assert.equal(describeSeries('mygo'), 'S1 · MyGO!!!!!')
  assert.equal(describeSeries('avemujica'), 'S2 · Ave Mujica')
  assert.equal(describeSeries(null), '季未知')
  assert.ok(describeSeries('spoiler').includes('未知季'))
})
