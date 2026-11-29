import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_QUIET_HOURS,
  QUOTE_COOLDOWN_MS,
  isQuietTime,
  shouldShowQuote
} from '../pet-quotes'
import type { QuietHours } from '../pet-quotes'

/**
 * 桌宠台词气泡的纯逻辑自检（DP-04）。
 *
 * 只钉两件"说不说"的事：免打扰时段（含跨零点）与冷却时间。
 * 「抽到的是不是这个角色自己的台词」在真库探针里验（那要 SQL 才作数）。
 */

function at(hour: number, minute = 0): Date {
  return new Date(2026, 9, 20, hour, minute, 0)
}

test('免打扰：默认 23:00–08:00，跨零点两侧都静默', () => {
  const quiet = DEFAULT_QUIET_HOURS
  assert.equal(isQuietTime(at(23, 30), quiet), true)
  assert.equal(isQuietTime(at(23, 0), quiet), true, '起点那一刻就算静默')
  assert.equal(isQuietTime(at(0, 1), quiet), true, '跨过零点仍然静默')
  assert.equal(isQuietTime(at(7, 59), quiet), true)
  assert.equal(isQuietTime(at(8, 0), quiet), false, '终点那一刻已经解除')
  assert.equal(isQuietTime(at(12, 0), quiet), false)
})

test('免打扰：关掉就全天可冒泡；start === end 视为不设区间', () => {
  const off: QuietHours = { enabled: false, startHour: 23, endHour: 8 }
  assert.equal(isQuietTime(at(2, 0), off), false)

  const same: QuietHours = { enabled: true, startHour: 9, endHour: 9 }
  assert.equal(isQuietTime(at(9, 30), same), false)
  assert.equal(isQuietTime(at(3, 0), same), false)
})

test('免打扰：不跨零点的时间段（13:00–15:00）', () => {
  const quiet: QuietHours = { enabled: true, startHour: 13, endHour: 15 }
  assert.equal(isQuietTime(at(12, 59), quiet), false)
  assert.equal(isQuietTime(at(13, 0), quiet), true)
  assert.equal(isQuietTime(at(14, 59), quiet), true)
  assert.equal(isQuietTime(at(15, 0), quiet), false)
})

test('冷却：刚冒过泡就不再冒；过了冷却才行；免打扰优先级最高', () => {
  const quiet: QuietHours = { enabled: true, startHour: 23, endHour: 8 }
  const noon = at(12, 0)
  assert.equal(shouldShowQuote(noon, quiet, null), true, '第一次可以')
  assert.equal(shouldShowQuote(noon, quiet, noon.getTime() - 1000), false, '刚说过就不说了')
  assert.equal(shouldShowQuote(noon, quiet, noon.getTime() - QUOTE_COOLDOWN_MS - 1), true)
  // 免打扰时段内，哪怕冷却是够的也不能冒
  assert.equal(shouldShowQuote(at(2, 0), quiet, null), false)
})
