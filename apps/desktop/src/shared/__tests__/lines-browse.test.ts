import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  LANDMARK_MIN_IMPORTANCE,
  MAX_EPISODE_TITLE,
  clampImportance,
  isLineSeries,
  labeledRatio,
  sanitizeEpisodeTitle
} from '../lines-browse'

/**
 * 剧情浏览的纯逻辑自检（P3-T06）。
 *
 * 钉住三件事：
 *   1. 集标题的边界（空串 = 清空、控制字符抹掉、超长截断）——标题要写进库；
 *   2. 重要度只认 1~5 的整数，非法输入**返回 null 让调用方报错**，不偷偷兜底成 1；
 *   3. 标注覆盖率：没台词时是 0，不是 100%（否则空库会被显示成"全标完了"）。
 */

test('集标题：空串 = 清空（null），去空白、抹控制字符、超长截断', () => {
  assert.equal(sanitizeEpisodeTitle('  春日影  '), '春日影')
  assert.equal(sanitizeEpisodeTitle(''), null)
  assert.equal(sanitizeEpisodeTitle('   '), null)
  assert.equal(sanitizeEpisodeTitle('a\u0000b\u001fc'), 'abc')
  assert.equal((sanitizeEpisodeTitle('长'.repeat(80)) as string).length, MAX_EPISODE_TITLE)
  assert.equal(sanitizeEpisodeTitle(null), undefined, '非字符串要能和"清空"区分开')
  assert.equal(sanitizeEpisodeTitle(42), undefined)
})

test('重要度：只认 1~5 的整数，越界/小数/非数字一律 null（不兜底）', () => {
  assert.equal(clampImportance(1), 1)
  assert.equal(clampImportance(5), 5)
  assert.equal(clampImportance(3.4), 3, '四舍五入到整数')
  assert.equal(clampImportance('4'), 4)
  assert.equal(clampImportance(0), null)
  assert.equal(clampImportance(6), null)
  assert.equal(clampImportance(-1), null)
  assert.equal(clampImportance('abc'), null)
  assert.equal(clampImportance(null), null)
  assert.equal(LANDMARK_MIN_IMPORTANCE, 3)
})

test('季白名单：只认 mygo / avemujica', () => {
  assert.equal(isLineSeries('mygo'), true)
  assert.equal(isLineSeries('avemujica'), true)
  assert.equal(isLineSeries('S1'), false)
  assert.equal(isLineSeries(null), false)
  assert.equal(isLineSeries(1), false)
})

test('标注覆盖率：没台词是 0；全标是 1；一半是一半；未标注多于总数也不出负数', () => {
  assert.equal(labeledRatio(0, 0), 0, '空库不能显示成 100%')
  assert.equal(labeledRatio(100, 0), 1)
  assert.equal(labeledRatio(100, 50), 0.5)
  assert.equal(labeledRatio(100, 100), 0)
  assert.equal(labeledRatio(10, 999), 0)
  assert.equal(labeledRatio(Number.NaN, 0), 0)
})
