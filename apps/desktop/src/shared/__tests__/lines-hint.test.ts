import assert from 'node:assert/strict'
import { test } from 'node:test'
import { previousSpeaker } from '../lines-browse'

/**
 * 说话人轮转提示（P3-T04 step 2）的选取规则。
 *
 * 这是"提示"不是"判断"：只在一集的已标注台词里往前找最近的一条。
 * 找不到就 null —— 宁可没有提示，也不编一个候选出来。
 */

const labeled = [
  { startMs: 1000, characterId: 1, name: '爱音' },
  { startMs: 5000, characterId: 2, name: '素世' },
  { startMs: 9000, characterId: 3, name: '灯' }
]

test('取目标之前最近的那一条', () => {
  assert.equal(previousSpeaker(labeled, 6000)?.name, '素世')
  assert.equal(previousSpeaker(labeled, 5001)?.name, '素世')
})

test('目标在第一句之前：没有候选（不往前编）', () => {
  assert.equal(previousSpeaker(labeled, 1000), null, '同一时刻不算"上一条"')
  assert.equal(previousSpeaker(labeled, 0), null)
})

test('目标在最后一句之后：取最后一句', () => {
  assert.equal(previousSpeaker(labeled, 99999)?.name, '灯')
})

test('乱序输入也取对（按 startMs 比较，不靠数组顺序）', () => {
  const shuffled = [labeled[2], labeled[0], labeled[1]]
  assert.equal(previousSpeaker(shuffled, 6000)?.name, '素世')
})

test('空列表 / 非有限时间戳 → null', () => {
  assert.equal(previousSpeaker([], 1000), null)
  const dirty = [{ startMs: Number.NaN, characterId: 9, name: '脏数据' }, ...labeled]
  assert.equal(previousSpeaker(dirty, 2000)?.name, '爱音', 'NaN 的那条要跳过')
})
