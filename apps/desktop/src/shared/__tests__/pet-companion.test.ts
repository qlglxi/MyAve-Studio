import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_SIT_MINUTES,
  DEFAULT_WATER_MINUTES,
  REMINDER_COOLDOWN_MS,
  REMINDER_TEXTS,
  isReminderDue,
  nextReminderAt,
  reminderMessage
} from '../pet-companion'

/**
 * 桌面陪伴的提醒逻辑（DP-07）。
 *
 * 钉三件事：
 *   1. 计时：到点才提醒；时间被往回拨（改系统时间）不追着催；
 *   2. 文案分角色：爱音与祥子的话**必须不一样**（任务书 step 3）；
 *   3. 提醒一律带「提醒」标签，不许冒充台词。
 */

const MINUTE = 60_000

test('计时：不到点不提醒，到点才提醒', () => {
  const startedAt = 1_000_000
  assert.equal(
    isReminderDue({ now: startedAt + 10 * MINUTE, lastAt: null, startedAt, intervalMs: 50 * MINUTE }),
    false
  )
  assert.equal(
    isReminderDue({ now: startedAt + 50 * MINUTE, lastAt: null, startedAt, intervalMs: 50 * MINUTE }),
    true,
    '正好到点要提醒'
  )
  assert.equal(
    isReminderDue({ now: startedAt + 51 * MINUTE, lastAt: null, startedAt, intervalMs: 50 * MINUTE }),
    true
  )
})

test('计时：提醒过之后从"上一次"重新算', () => {
  const startedAt = 0
  const lastAt = 100 * MINUTE
  assert.equal(isReminderDue({ now: lastAt + 49 * MINUTE, lastAt, startedAt, intervalMs: 50 * MINUTE }), false)
  assert.equal(isReminderDue({ now: lastAt + 50 * MINUTE, lastAt, startedAt, intervalMs: 50 * MINUTE }), true)
})

test('计时：时间往回拨（改系统时间）不追着催；间隔为 0 也不提醒', () => {
  assert.equal(isReminderDue({ now: 1000, lastAt: null, startedAt: 10_000, intervalMs: MINUTE }), false)
  assert.equal(isReminderDue({ now: 10_000 + MINUTE, lastAt: null, startedAt: 10_000, intervalMs: 0 }), false)
})

test('下一次提醒时刻', () => {
  assert.equal(nextReminderAt({ lastAt: null, startedAt: 500, intervalMs: 1000 }), 1500)
  assert.equal(nextReminderAt({ lastAt: 9000, startedAt: 500, intervalMs: 1000 }), 10_000)
})

test('文案分角色：爱音与祥子同一件事说的话不一样，但都标着「提醒」', () => {
  const anon = reminderMessage('sit', 'anon')
  const sakiko = reminderMessage('sit', 'sakiko')
  assert.notEqual(anon.text, sakiko.text, '两个角色的口吻必须能区分')
  assert.equal(anon.label, '提醒')
  assert.equal(sakiko.label, '提醒')
  assert.equal(anon.text, REMINDER_TEXTS.anon.sit)
  assert.equal(sakiko.text, REMINDER_TEXTS.sakiko.sit)

  const drink = reminderMessage('water', 'anon')
  assert.equal(drink.tone, 'drink')
  assert.equal(reminderMessage('sit', 'anon').tone, 'move')
  assert.notEqual(reminderMessage('water', 'anon').text, reminderMessage('sit', 'anon').text, '喝水与久坐的话也不同')
})

test('默认值与冷却：默认 50 分钟久坐 / 45 分钟喝水，冷却 5 分钟', () => {
  assert.equal(DEFAULT_SIT_MINUTES, 50)
  assert.equal(DEFAULT_WATER_MINUTES, 45)
  assert.equal(REMINDER_COOLDOWN_MS, 5 * MINUTE)
})
