import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAnalysisRunner } from '../analysis-runner'
import type { AnalysisRunnerDeps } from '../analysis-runner'
import type { AnalysisTarget } from '@main/data/lines-analysis'

/**
 * 批处理执行器（P3-T05）。
 *
 * 钉住三件任务书明确要求的：
 *   · 失败**只重试 2 次**（总共 3 次尝试），不是无限重试；
 *   · 写回失败的条目不装作成功；
 *   · 取消之后立刻停手，已经写回的不回滚。
 */

const targets: AnalysisTarget[] = [
  { id: 1, text: '第一句', characterName: '爱音', episodeId: 10, startMs: 1000 },
  { id: 2, text: '第二句', characterName: '素世', episodeId: 10, startMs: 2000 },
  { id: 3, text: '第三句', characterName: null, episodeId: 10, startMs: 3000 }
]

function makeDeps(overrides: Partial<AnalysisRunnerDeps> = {}) {
  const saved: Array<{ lineId: number; analysis: string }> = []
  const calls: string[] = []
  const deps: AnalysisRunnerDeps = {
    listTargets: (limit) => targets.filter((item) => !saved.some((row) => row.lineId === item.id)).slice(0, limit),
    episodeTexts: () => ['第一句', '第二句', '第三句'],
    saveAnalysis: (lineId, analysis) => {
      saved.push({ lineId, analysis })
      return true
    },
    complete: async (messages) => {
      calls.push(messages[messages.length - 1].content)
      return { ok: true, text: `分析：第 ${calls.length} 次请求的结论` }
    },
    retryDelayMs: 0,
    ...overrides
  }
  return { deps, saved, calls }
}

test('全部成功：逐条写回、进度到 100%、结束语说清成功几条', async () => {
  const { deps, saved } = makeDeps()
  const runner = createAnalysisRunner(deps)
  const started = runner.start(10)
  assert.equal(started.total, 3)
  assert.equal(started.running, true)

  const done = await runner.runToCompletion()
  assert.equal(done.done, 3)
  assert.equal(done.failed, 0)
  assert.equal(done.finished, true)
  assert.equal(done.running, false)
  assert.equal(saved.length, 3)
  assert.match(done.summary ?? '', /成功 3 条/)
})

test('每条都带上下文（请求里有前一句与后一句）', async () => {
  const { deps, calls } = makeDeps()
  const runner = createAnalysisRunner(deps)
  runner.start(10)
  await runner.runToCompletion()
  assert.ok(calls[1].includes('第一句'), '第二句的请求里要带上一句')
  assert.ok(calls[1].includes('第三句'), '也要带下一句')
})

test('稳定失败：只尝试 3 次（1 正式 + 2 重试），然后进失败清单', async () => {
  let attempts = 0
  const { deps } = makeDeps({
    listTargets: () => (attempts === 0 ? [targets[0]] : []),
    complete: async () => {
      attempts += 1
      return { ok: false, error: '对方 500' }
    }
  })
  const runner = createAnalysisRunner(deps)
  runner.start(1)
  const done = await runner.runToCompletion()
  assert.equal(attempts, 3, '一次正式 + 两次重试')
  assert.equal(done.failed, 1)
  assert.equal(done.done, 0)
  assert.equal(done.failures.length, 1)
  assert.match(done.failures[0].reason, /500/)
})

test('第一次失败、第二次成功：不算失败（重试真的有用）', async () => {
  let attempts = 0
  const saved: number[] = []
  const { deps } = makeDeps({
    listTargets: () => [targets[0]],
    saveAnalysis: (lineId) => {
      saved.push(lineId)
      return true
    },
    complete: async () => {
      attempts += 1
      return attempts === 1 ? { ok: false, error: '抖了一下' } : { ok: true, text: '第二次成了' }
    }
  })
  const runner = createAnalysisRunner(deps)
  runner.start(1)
  const done = await runner.runToCompletion()
  assert.equal(done.done, 1)
  assert.equal(done.failed, 0)
  assert.deepEqual(saved, [1])
})

test('返回空内容算失败（不当成"分析好了"）', async () => {
  const { deps } = makeDeps({
    listTargets: () => [targets[0]],
    complete: async () => ({ ok: true, text: '   ' })
  })
  const runner = createAnalysisRunner(deps)
  runner.start(1)
  const done = await runner.runToCompletion()
  assert.equal(done.done, 0)
  assert.equal(done.failed, 1)
  assert.match(done.failures[0].reason, /空内容/)
})

test('取消：立刻停手，已经写回的不回滚，结束语承认取消了', async () => {
  let processed = 0
  const saved: number[] = []
  const { deps } = makeDeps({
    listTargets: (limit) => targets.slice(processed, processed + limit),
    saveAnalysis: (lineId) => {
      saved.push(lineId)
      return true
    },
    complete: async () => {
      processed += 1
      return { ok: true, text: '好了' }
    }
  })
  const runner = createAnalysisRunner(deps)
  runner.start(10)
  runner.cancel()
  const done = await runner.runToCompletion()
  assert.equal(done.canceled, true)
  assert.equal(done.finished, true)
  assert.equal(done.running, false)
  assert.ok(saved.length <= 1, '取消之后最多只跑完手上那一条')
})

test('没有可分析的条目：不跑、直接 finished', async () => {
  const { deps, calls } = makeDeps({ listTargets: () => [] })
  const runner = createAnalysisRunner(deps)
  const started = runner.start(10)
  assert.equal(started.total, 0)
  assert.equal(started.finished, true)
  const done = await runner.runToCompletion()
  assert.equal(done.done, 0)
  assert.equal(calls.length, 0, '一条都没跑就不该发请求')
})
