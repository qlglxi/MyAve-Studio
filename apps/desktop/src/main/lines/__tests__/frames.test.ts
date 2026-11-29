import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assembleFrames } from '../frames'
import { createFramesCache } from '../frames-cache'
import type { ShotCandidate, ShotMissingReason } from '../../../shared/lines-shot'

/**
 * 画面窗口装配（P3-T03）· 纯逻辑自检。
 *
 * 钉住任务书那几条 forbidden：
 *   · 开头/结尾少几张不是错误（给提示、不崩、不编造）；
 *   · 主帧没抽帧 / 文件没了要说清原因，不能画破图；
 *   · 同一个 lineId 在缓存有效期内复用，第二次不重新解析。
 */

function candidate(id: number, startMs: number | null, shot: string | null = `shots/S01E01/${id}.jpg`): ShotCandidate {
  return { id, startMs, midMs: startMs, shot, text: `第 ${id} 句` }
}

/** 所有 shot 都能解析（模拟目录配好、文件都在） */
function alwaysResolve(shot: string | null): { url: string } | { url: null; reason: ShotMissingReason } {
  if (shot === null) return { url: null, reason: 'no-shot-field' }
  return { url: `myave-shot://frame/${encodeURIComponent(shot)}` }
}

test('正常窗口：主帧在中间，前后各 2 张，offset 连续', () => {
  const result = assembleFrames({
    main: candidate(10, 1000),
    prev: [candidate(8, 800), candidate(9, 900)],
    next: [candidate(11, 1100), candidate(12, 1200)],
    resolve: alwaysResolve
  })
  assert.equal(result.hasMain, true)
  assert.deepEqual(
    result.frames.map((frame) => [frame.lineId, frame.offset]),
    [
      [8, -2],
      [9, -1],
      [10, 0],
      [11, 1],
      [12, 2]
    ]
  )
  assert.equal(result.notice, null)
})

test('这一集第一句：前面没有画面，只给提示不当错误', () => {
  const result = assembleFrames({
    main: candidate(1, 100),
    prev: [],
    next: [candidate(2, 200)],
    resolve: alwaysResolve
  })
  assert.equal(result.frames.length, 2)
  assert.equal(result.hasMain, true)
  assert.match(result.notice ?? '', /第一句/)
})

test('这一集最后一句：后面没有画面，同样只提示', () => {
  const result = assembleFrames({
    main: candidate(9, 900),
    prev: [candidate(8, 800)],
    next: [],
    resolve: alwaysResolve
  })
  assert.equal(result.frames.length, 2)
  assert.match(result.notice ?? '', /最后一句/)
})

test('只有一句：前后都没有，说明只有一张', () => {
  const result = assembleFrames({ main: candidate(1, 100), prev: [], next: [], resolve: alwaysResolve })
  assert.equal(result.frames.length, 1)
  assert.match(result.notice ?? '', /只有这一句/)
})

test('radius = 1：窗口收窄成 3 张（主帧 + 前后各 1）', () => {
  const result = assembleFrames({
    main: candidate(5, 500),
    prev: [candidate(3, 300), candidate(4, 400)],
    next: [candidate(6, 600), candidate(7, 700)],
    resolve: alwaysResolve,
    radius: 1
  })
  assert.deepEqual(
    result.frames.map((frame) => frame.offset),
    [-1, 0, 1]
  )
})

test('主帧没抽帧：hasMain=false，帧还在但带 missing 原因（不画破图）', () => {
  const result = assembleFrames({
    main: candidate(5, 500, null),
    prev: [],
    next: [],
    resolve: alwaysResolve
  })
  assert.equal(result.hasMain, false)
  assert.equal(result.frames[0]?.missing, 'no-shot-field')
  assert.match(result.notice ?? '', /还没有抽帧记录/)
})

test('相邻帧缺图：主帧照常，notice 说明缺了几张', () => {
  const result = assembleFrames({
    main: candidate(5, 500),
    prev: [candidate(4, 400, 'shots/S01E01/没了.jpg')],
    next: [],
    resolve: (shot) => (shot === 'shots/S01E01/没了.jpg' ? { url: null, reason: 'file-missing' } : alwaysResolve(shot)),
    radius: 1
  })
  assert.equal(result.hasMain, true)
  assert.match(result.notice ?? '', /1 张画面拿不到/)
})

test('主帧在库里找不到：返回空窗口 + 一句人话，不抛异常', () => {
  const result = assembleFrames({ main: null, prev: [], next: [], resolve: alwaysResolve })
  assert.deepEqual(result.frames, [])
  assert.equal(result.hasMain, false)
  assert.match(result.notice ?? '', /找不到了/)
})

test('缓存：命中返回 cached=true，过期后不再命中，clear 立刻失效', () => {
  let ticks = 0
  const cache = createFramesCache<string>({ ttlMs: 1000, maxEntries: 2, now: () => ticks })

  cache.set(1, 'a')
  assert.deepEqual(cache.get(1), { value: 'a', cached: true })

  ticks = 500
  assert.ok(cache.get(1))
  ticks = 1500
  assert.equal(cache.get(1), null)

  cache.set(2, 'b')
  cache.clear()
  assert.equal(cache.get(2), null)
  assert.equal(cache.size(), 0)
})

test('缓存：超过上限先丢最早的（不会无限长）', () => {
  const cache = createFramesCache<number>({ maxEntries: 2, now: () => 0 })
  cache.set(1, 1)
  cache.set(2, 2)
  cache.set(3, 3)
  assert.equal(cache.get(1), null)
  assert.deepEqual(cache.get(2), { value: 2, cached: true })
  assert.deepEqual(cache.get(3), { value: 3, cached: true })
})