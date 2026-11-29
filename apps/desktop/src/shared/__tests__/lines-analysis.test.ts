import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ANALYSIS_RETRIES,
  CONTEXT_AROUND,
  MAX_ANALYSIS_CHARS,
  TOKENS_PER_LINE,
  buildAnalysisPrompt,
  describePreview,
  estimateAnalysis,
  sanitizeAnalysis,
  sliceContext
} from '../lines-analysis'

/**
 * AI 剧情分析（P3-T05）的纯逻辑。
 *
 * 钉住三件：上下文只在本集内切、消耗预估是"条数 × 经验值"、分析文本写回前要清洗截断。
 */

test('上下文：前后各 N 句，越界就少给，不补假数据', () => {
  const lines = ['一', '二', '三', '四', '五']
  const middle = sliceContext(lines, 2)
  assert.deepEqual(middle.before, ['一', '二'])
  assert.equal(middle.target, '三')
  assert.deepEqual(middle.after, ['四', '五'])
  assert.equal(CONTEXT_AROUND, 2)

  const head = sliceContext(lines, 0)
  assert.deepEqual(head.before, [], '第一条没有"前一句"，不编')
  assert.deepEqual(head.after, ['二', '三'])

  const tail = sliceContext(lines, 4)
  assert.deepEqual(tail.after, [])
  assert.equal(tail.target, '五')

  assert.deepEqual(sliceContext([], 0), { before: [], target: '', after: [] }, '空集不炸')
  assert.equal(sliceContext(lines, 999).target, '五', '越界夹到末尾')
})

test('消耗预估：条数 × 经验值；0 与脏值都是 0', () => {
  assert.deepEqual(estimateAnalysis(3), { requests: 3, tokens: 3 * TOKENS_PER_LINE })
  assert.deepEqual(estimateAnalysis(0), { requests: 0, tokens: 0 })
  assert.deepEqual(estimateAnalysis(-5), { requests: 0, tokens: 0 })
  assert.deepEqual(estimateAnalysis(Number.NaN), { requests: 0, tokens: 0 })
  assert.equal(estimateAnalysis(2.9).requests, 2, '小数向下取整')
})

test('预览那几行：范围 / 待分析 / 跳过 / 估算 / 没配接口的引导', () => {
  const lines = describePreview({ series: 'mygo', episodeNo: 3 }, 12, 4, true)
  assert.ok(lines[0].includes('第 3 集'))
  assert.ok(lines[1].includes('待分析 12 条'))
  assert.ok(lines[1].includes('已有分析 4 条'))
  assert.ok(lines[2].includes('12 次请求'))
  assert.equal(lines.length, 3, '配好了就不多嘴')

  const unconfigured = describePreview({ series: null, episodeNo: null }, 0, 0, false)
  assert.ok(unconfigured[2].includes('没有需要分析的台词'))
  assert.ok(unconfigured.some((line) => line.includes('还没配好 AI 接口')))
})

test('分析文本清洗：去掉"分析："前缀、压空白、超长截断', () => {
  assert.equal(sanitizeAnalysis('分析：她在逞强。'), '她在逞强。')
  assert.equal(sanitizeAnalysis('  剧情分析 : 这里是转折  '), '这里是转折')
  assert.equal(sanitizeAnalysis('   '), null)
  assert.equal(sanitizeAnalysis('你好\n\n世界'), '你好 世界')

  const long = '啊'.repeat(MAX_ANALYSIS_CHARS + 20)
  const cleaned = sanitizeAnalysis(long)
  assert.ok(cleaned)
  assert.equal(cleaned.length, MAX_ANALYSIS_CHARS + 2)
  assert.ok(cleaned.endsWith('……'))
})

test('提示词：要求不复述台词、不编后续，并把前后文与说话人带上', () => {
  const prompt = buildAnalysisPrompt({
    before: ['上一句'],
    target: '这一句',
    after: ['下一句'],
    characterName: '爱音'
  })
  assert.match(prompt.system, /不要复述台词原文/)
  assert.match(prompt.system, /不要编造后续剧情/)
  assert.match(prompt.user, /上一句/)
  assert.match(prompt.user, /这一句/)
  assert.match(prompt.user, /下一句/)
  assert.match(prompt.user, /爱音/)

  const noContext = buildAnalysisPrompt({ before: [], target: '孤句', after: [], characterName: null })
  assert.match(noContext.user, /没有上一句/)
  assert.match(noContext.user, /没有下一句/)
  assert.match(noContext.user, /说话人未知/)
})

test('重试次数就是任务书要求的那两次', () => {
  assert.equal(ANALYSIS_RETRIES, 2)
})
