import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_PET_SETTINGS,
  PET_OPACITY_MIN,
  PET_SCALE_MAX,
  PET_SCALE_MIN,
  QUOTE_INTERVAL_MAX,
  QUOTE_INTERVAL_MIN,
  normalizePetSettings,
  pickPetSettingsPatch
} from '../pet-settings'

/**
 * 桌宠设置的规范化自检（DP-08）。
 *
 * 重点：**坏数据不许把设置页弄挂** —— 缺项回默认、越界夹边界、认不出的键丢掉。
 * 这些都是"设置被手改坏"时唯一能兜住的地方。
 */

test('空输入 → 全默认（与 DP-04 的默认一致：23~8、60 秒、anon）', () => {
  const settings = normalizePetSettings(null)
  assert.deepEqual(settings, DEFAULT_PET_SETTINGS)
  assert.equal(settings.character, 'anon')
  assert.equal(settings.quoteIntervalSec, 60)
  assert.equal(settings.quietStart, 23)
  assert.equal(settings.quietEnd, 8)
})

test('越界值夹到边界：透明度、缩放、台词间隔', () => {
  const settings = normalizePetSettings({ opacity: 0, scale: 9, quoteIntervalSec: 5 })
  assert.equal(settings.opacity, PET_OPACITY_MIN, '透明度不能低到看不见')
  assert.equal(settings.scale, PET_SCALE_MAX)
  assert.equal(settings.quoteIntervalSec, QUOTE_INTERVAL_MIN, '间隔不能少于 30 秒')

  const low = normalizePetSettings({ scale: 0.1, quoteIntervalSec: 99999 })
  assert.equal(low.scale, PET_SCALE_MIN)
  assert.equal(low.quoteIntervalSec, QUOTE_INTERVAL_MAX)
})

test('角色只认白名单；布尔接受 1/0 字符串；小时只认 0~23 的整数', () => {
  assert.equal(normalizePetSettings({ character: 'lami' }).character, 'anon')
  assert.equal(normalizePetSettings({ character: 'sakiko' }).character, 'sakiko')

  assert.equal(normalizePetSettings({ enabled: '0' }).enabled, false)
  assert.equal(normalizePetSettings({ enabled: 1 }).enabled, true)

  assert.equal(normalizePetSettings({ quietStart: 25 }).quietStart, 23)
  assert.equal(normalizePetSettings({ quietStart: 5.5 }).quietStart, 23)
  assert.equal(normalizePetSettings({ quietEnd: 0 }).quietEnd, 0, '0 点是合法小时')
})

test('patch 只挑白名单键：夹带的字段一律丢掉', () => {
  const patch = pickPetSettingsPatch({ opacity: 0.8, colour: '#ff0000', hidden: true, enabled: false })
  assert.deepEqual(patch, { opacity: 0.8, enabled: false })
  assert.deepEqual(pickPetSettingsPatch(null), {})
  assert.deepEqual(pickPetSettingsPatch('nope'), {})
})

test('规范化保留未提供的项（以当前设置为基准）', () => {
  const current = { ...DEFAULT_PET_SETTINGS, opacity: 0.7, character: 'sakiko' as const }
  const next = normalizePetSettings({ quoteIntervalSec: 120 }, current)
  assert.equal(next.opacity, 0.7, '没改的项不许被默认值覆盖')
  assert.equal(next.character, 'sakiko')
  assert.equal(next.quoteIntervalSec, 120)
})
