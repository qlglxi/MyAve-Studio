import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createBanterScheduler } from '../banter'
import { parseBanters } from '@shared/pet-banter'
import type { BanterLine } from '@shared/pet-banter'

/**
 * 互相吐槽的调度器（DP-09）。
 *
 * 钉住任务书那三条：关掉时**零加载零触发**、频率受控、台词池标注清楚。
 */

const POOL = join(process.cwd(), '..', '..', 'db', 'seed', 'pet-banters.json')

function makeScheduler(options: { enabled?: boolean; maxPerHour?: number; at?: Date; idleMs?: number } = {}) {
  const sent: BanterLine[] = []
  const at = options.at ?? new Date(2026, 9, 21, 14, 0, 0) // 14:00 整
  const fixed = at.getTime()
  const scheduler = createBanterScheduler({
    poolFile: () => POOL,
    isEnabled: () => options.enabled ?? true,
    maxPerHour: () => options.maxPerHour ?? 2,
    send: (line) => sent.push(line),
    lastInteraction: () => fixed - (options.idleMs ?? 0),
    now: () => fixed,
    setIntervalFn: () => 1,
    clearIntervalFn: () => {}
  })
  return { scheduler, sent }
}

test('真台词池：至少 16 条，全部合法，四个场景都有', () => {
  const raw = JSON.parse(readFileSync(POOL, 'utf8')) as unknown
  const parsed = parseBanters(raw)
  assert.ok(parsed.length >= 16, `台词池只有 ${parsed.length} 条`)
  const scenes = new Set(parsed.map((item) => item.scene))
  for (const scene of ['idle', 'task-done', 'hourly', 'late-night']) {
    assert.ok(scenes.has(scene as never), `${scene} 场景没有台词`)
  }
  assert.ok(parsed.every((item) => item.from !== item.to))
})

test('关掉时：连台词池都不加载，一次都不发', () => {
  const { scheduler, sent } = makeScheduler({ enabled: false })
  assert.equal(scheduler.tick(), null)
  assert.equal(scheduler.notifyTaskDone(), null)
  assert.equal(sent.length, 0)
  assert.equal(scheduler.poolSize(), 0, '关着就不该读文件')
})

test('开着 + 整点：说一次，且推给的是真台词', () => {
  const { scheduler, sent } = makeScheduler()
  const line = scheduler.tick()
  assert.ok(line)
  assert.equal(sent.length, 1)
  assert.equal(line?.scene, 'hourly')
  assert.ok(line?.fromLine.length ?? 0 > 0)
})

test('频率受控：一小时只给 2 次，第三次空手而归', () => {
  const { scheduler, sent } = makeScheduler({ maxPerHour: 2 })
  scheduler.tick()
  scheduler.tick()
  assert.equal(sent.length, 2)
  assert.equal(scheduler.tick(), null)
  assert.equal(sent.length, 2)
})

test('上限改成 0：立刻闭嘴（设置改了不用重启）', () => {
  let max = 2
  const sent: BanterLine[] = []
  const scheduler = createBanterScheduler({
    poolFile: () => POOL,
    isEnabled: () => true,
    maxPerHour: () => max,
    send: (line) => sent.push(line),
    lastInteraction: () => new Date(2026, 9, 21, 14, 0, 0).getTime(),
    now: () => new Date(2026, 9, 21, 14, 0, 0).getTime()
  })
  scheduler.tick()
  assert.equal(sent.length, 1)
  max = 0
  scheduler.tick()
  assert.equal(sent.length, 1, '改成 0 之后不再出声')
})

test('任务完成：走 task-done 场景（不是随便抓一条）', () => {
  const { scheduler, sent } = makeScheduler()
  const line = scheduler.notifyTaskDone()
  assert.equal(line?.scene, 'task-done')
  assert.equal(sent[0].scene, 'task-done')
})

test('长时间无操作：不是整点时靠 idleness 触发 idle 场景', () => {
  const sent: BanterLine[] = []
  const fixed = new Date(2026, 9, 21, 14, 5, 0).getTime() // 14:05，不是整点
  const scheduler = createBanterScheduler({
    poolFile: () => POOL,
    isEnabled: () => true,
    maxPerHour: () => 2,
    send: (line) => sent.push(line),
    lastInteraction: () => fixed - 31 * 60 * 1000, // 31 分钟没动
    now: () => fixed
  })
  const line = scheduler.tick()
  assert.equal(line?.scene, 'idle')
  assert.equal(sent.length, 1)
})

test('刚操作过、又不是整点：什么都不说（不硬凑）', () => {
  const fixed = new Date(2026, 9, 21, 14, 5, 0).getTime()
  const sent: BanterLine[] = []
  const scheduler = createBanterScheduler({
    poolFile: () => POOL,
    isEnabled: () => true,
    maxPerHour: () => 2,
    send: (line) => sent.push(line),
    lastInteraction: () => fixed - 1000,
    now: () => fixed
  })
  assert.equal(scheduler.tick(), null)
  assert.equal(sent.length, 0)
})
