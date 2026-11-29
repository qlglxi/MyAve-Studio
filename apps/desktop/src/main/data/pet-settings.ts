/**
 * 数据层 · 桌宠设置（DP-08）
 *
 * 设置全部落在 settings 表，键前缀 `pet.`（白名单在 data/settings.ts 里）：
 *   pet.enabled            1/0        总开关
 *   pet.character          anon/sakiko
 *   pet.scale              0.7~1.5
 *   pet.opacity            0.3~1
 *   pet.alwaysOnTop        1/0
 *   pet.clickThrough       1/0
 *   pet.quote.interval     30~600 秒
 *   pet.quiet.enabled      1/0
 *   pet.quiet.start        0~23
 *   pet.quiet.end          0~23
 *
 * 三条规矩：
 *   · 读：缺省与脏数据都回默认值（设置页不能因为一个坏值打不开）；
 *   · 写：只写白名单里的键，值先规范化再落库；
 *   · 恢复默认：只删这些**行为键**，不动 `pet.window.*`（那是窗口位置/大小，不是设置）。
 *
 * 本文件不 import electron：库句柄传进来，探针里能直接跑。
 */
import type { Database } from 'better-sqlite3'
import {
  DEFAULT_PET_SETTINGS,
  normalizePetSettings,
  pickPetSettingsPatch
} from '../../shared/pet-settings'
import type { PetSettings } from '../../shared/pet-settings'
import { deleteSetting, readSetting, writeSetting } from './settings'

/** 行为键 → settings 键名 */
const KEY_MAP: Record<keyof PetSettings, string> = {
  enabled: 'pet.enabled',
  character: 'pet.character',
  scale: 'pet.scale',
  opacity: 'pet.opacity',
  alwaysOnTop: 'pet.alwaysOnTop',
  clickThrough: 'pet.clickThrough',
  quoteIntervalSec: 'pet.quote.interval',
  quietEnabled: 'pet.quiet.enabled',
  quietStart: 'pet.quiet.start',
  quietEnd: 'pet.quiet.end',
  companionEnabled: 'pet.companion.enabled',
  sitMinutes: 'pet.companion.sit',
  waterMinutes: 'pet.companion.water',
  banterEnabled: 'pet.banter.enabled',
  banterMaxPerHour: 'pet.banter.maxPerHour'
}

/** 布尔键：存 1/0 */
const BOOLEAN_KEYS: Array<keyof PetSettings> = [
  'enabled',
  'alwaysOnTop',
  'clickThrough',
  'quietEnabled',
  'companionEnabled'
]

/** 读当前设置（缺省 / 脏数据 → 默认值） */
export function readPetSettings(db: Database): PetSettings {
  const raw: Record<string, unknown> = {}
  for (const [field, key] of Object.entries(KEY_MAP) as Array<[keyof PetSettings, string]>) {
    const value = readSetting(db, key)
    if (value === null) continue
    raw[field] = BOOLEAN_KEYS.includes(field) ? value === '1' : value
  }
  return normalizePetSettings(raw, DEFAULT_PET_SETTINGS)
}

/** 写一份补丁（只认白名单键，值先规范化），返回写后的完整设置 */
export function writePetSettings(db: Database, patch: unknown): PetSettings {
  const picked = pickPetSettingsPatch(patch)
  const current = readPetSettings(db)
  const next = normalizePetSettings(picked, current)

  for (const [field, key] of Object.entries(KEY_MAP) as Array<[keyof PetSettings, string]>) {
    const value = next[field]
    writeSetting(db, key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value))
  }
  return next
}

/**
 * 恢复默认：删掉全部行为键（不留旧键），返回默认值。
 * **不动** `pet.window.*` —— 窗口位置是用户摆出来的，不是"设置"。
 */
export function resetPetSettings(db: Database): PetSettings {
  for (const key of Object.values(KEY_MAP)) {
    deleteSetting(db, key)
  }
  return { ...DEFAULT_PET_SETTINGS }
}

/** 键名表（自检/文档用） */
export const PET_SETTING_KEYS_MAP = KEY_MAP
