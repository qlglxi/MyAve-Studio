import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPetStateMachine } from '../state'

/**
 * 桌宠四态状态机（DP-03）自检。
 *
 * 红线（任务书 forbidden）：**不许伪造进度**、无任务时状态恒为 idle。
 * 所以这里的用例重点不是"能不能变状态"，而是"**不该动的时候一个像素都不许动**"：
 *   - 没任务时来进度事件 → 忽略（不许凭空进 working）；
 *   - 别人的任务事件 → 忽略（不许串台）；
 *   - 刚排队还没收到真实进度 → progress 必须是 null（不许先画个 0%）。
 */

/** 造一台可控时钟的状态机（tick 由测试显式调，不依赖真实定时器） */
function machine(options: { settleMs?: number } = {}): {
  sm: ReturnType<typeof createPetStateMachine>
  seen: string[]
} {
  const seen: string[] = []
  let clock = 1000
  const sm = createPetStateMachine({
    now: () => clock,
    settleMs: options.settleMs ?? 4000,
    onChange: (snapshot) => {
      seen.push(`${snapshot.state}:${snapshot.taskId ?? '-'}`)
    }
  })
  // 让测试能推进时钟
  ;(sm as unknown as { __advance: (ms: number) => void }).__advance = (ms: number) => {
    clock += ms
  }
  return { sm, seen }
}

function advance(sm: ReturnType<typeof createPetStateMachine>, ms: number): void {
  ;(sm as unknown as { __advance: (ms: number) => void }).__advance(ms)
}

test('没有任务时状态恒为 idle', () => {
  const { sm } = machine()
  assert.equal(sm.snapshot().state, 'idle')
  assert.equal(sm.snapshot().taskId, null)
  assert.equal(sm.snapshot().progress, null)
  // 空转多久都还是 idle
  advance(sm, 60_000)
  assert.equal(sm.tick().state, 'idle')
})

test('排队后即进入 working，但不许先画一个假的进度', () => {
  const { sm } = machine()
  sm.apply({ kind: 'queued', taskId: 't1' })
  const snapshot = sm.snapshot()
  assert.equal(snapshot.state, 'working')
  assert.equal(snapshot.taskId, 't1')
  assert.equal(snapshot.progress, null, '还没收到真实进度就不许有进度值（不许伪造 0%）')
})

test('真实进度事件才更新进度，且只认当前任务', () => {
  const { sm } = machine()
  sm.apply({ kind: 'queued', taskId: 't1' })
  sm.apply({ kind: 'progress', taskId: 't1', value: 3, max: 10 })
  assert.deepEqual(sm.snapshot().progress, { value: 3, max: 10 })

  // 别人的任务（或过期任务）的进度一律忽略，不许串台
  sm.apply({ kind: 'progress', taskId: 't9', value: 9, max: 10 })
  assert.deepEqual(sm.snapshot().progress, { value: 3, max: 10 })
})

test('没有任务时来的进度事件被忽略，不会凭空进入 working', () => {
  const { sm } = machine()
  const before = sm.snapshot()
  sm.apply({ kind: 'progress', taskId: 'ghost', value: 5, max: 10 })
  const after = sm.snapshot()
  assert.equal(after.state, 'idle')
  assert.equal(after.taskId, null)
  assert.equal(after.progress, null)
  assert.equal(after.since, before.since, '被忽略的事件不该刷新时间戳')
})

test('非法进度值（NaN / 负数 / max 为 0）一律忽略', () => {
  const { sm } = machine()
  sm.apply({ kind: 'queued', taskId: 't1' })
  for (const bad of [
    { value: Number.NaN, max: 10 },
    { value: 1, max: 0 },
    { value: -1, max: 10 },
    { value: 1, max: Number.POSITIVE_INFINITY }
  ]) {
    sm.apply({ kind: 'progress', taskId: 't1', ...bad })
    assert.equal(sm.snapshot().progress, null, `非法进度不该被记下：${JSON.stringify(bad)}`)
  }
})

test('完成 -> success，失败 -> error，且失败要带上原因', () => {
  const { sm } = machine()
  sm.apply({ kind: 'queued', taskId: 't1' })
  sm.apply({ kind: 'started', taskId: 't1' })
  sm.apply({ kind: 'completed', taskId: 't1' })
  assert.equal(sm.snapshot().state, 'success')

  sm.apply({ kind: 'queued', taskId: 't2' })
  sm.apply({ kind: 'failed', taskId: 't2', detail: '显存不够' })
  assert.equal(sm.snapshot().state, 'error')
  assert.equal(sm.snapshot().detail, '显存不够')
})

test('别人的完成 / 失败事件不影响当前任务', () => {
  const { sm } = machine()
  sm.apply({ kind: 'queued', taskId: 't1' })
  sm.apply({ kind: 'completed', taskId: 't9' })
  assert.equal(sm.snapshot().state, 'working', '别的任务完成不该把我的任务标成 success')
  sm.apply({ kind: 'failed', taskId: 't9', detail: '别人的失败' })
  assert.equal(sm.snapshot().state, 'working')
  assert.equal(sm.snapshot().detail, null)
})

test('success / error 展示一会儿后自动收回 idle（不永远挂着）', () => {
  const { sm } = machine({ settleMs: 4000 })
  sm.apply({ kind: 'queued', taskId: 't1' })
  sm.apply({ kind: 'completed', taskId: 't1' })
  assert.equal(sm.snapshot().state, 'success')

  advance(sm, 3999)
  assert.equal(sm.tick().state, 'success', '还没到点就不该收回')
  advance(sm, 2)
  assert.equal(sm.tick().state, 'idle', '到点要收回 idle')
  assert.equal(sm.tick().progress, null, '收回时进度要清掉')
})

test('settleMs = 0 表示不自动收回（一直显示结果）', () => {
  const { sm } = machine({ settleMs: 0 })
  sm.apply({ kind: 'queued', taskId: 't1' })
  sm.apply({ kind: 'completed', taskId: 't1' })
  advance(sm, 600_000)
  assert.equal(sm.tick().state, 'success')
})

test('状态变化才回调（同样的状态重复上报不重复打扰界面）', () => {
  const { sm, seen } = machine()
  sm.apply({ kind: 'queued', taskId: 't1' })
  assert.deepEqual(seen, ['working:t1'])
  sm.apply({ kind: 'progress', taskId: 't1', value: 1, max: 5 })
  assert.deepEqual(seen, ['working:t1'], '只有进度变、状态没变，不该再发一次状态回调')
  sm.apply({ kind: 'progress', taskId: 't1', value: 2, max: 5 })
  assert.deepEqual(seen, ['working:t1'])
  sm.apply({ kind: 'completed', taskId: 't1' })
  assert.deepEqual(seen, ['working:t1', 'success:t1'])
})

test('每个状态都带一句角色口吻的台词（气泡用），且可被替换', () => {
  const { sm } = machine()
  assert.ok(sm.snapshot().line.length > 0, 'idle 也要有话可说')
  sm.apply({ kind: 'queued', taskId: 't1' })
  assert.ok(sm.snapshot().line.length > 0)
  sm.apply({ kind: 'failed', taskId: 't1', detail: '连不上' })
  assert.ok(sm.snapshot().line.includes('连不上') || sm.snapshot().line.length > 0)

  const custom = createPetStateMachine({ lines: { idle: '人家在哦' } })
  assert.equal(custom.snapshot().line, '人家在哦')
})

test('dispose 之后不再回调（防止窗口关掉后还往死对象上推）', () => {
  const { sm, seen } = machine()
  sm.dispose()
  sm.apply({ kind: 'queued', taskId: 't1' })
  assert.deepEqual(seen, [], 'dispose 之后不该再有回调')
})
