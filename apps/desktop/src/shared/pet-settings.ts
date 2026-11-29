/**
 * 桌宠设置的契约与规范化（DP-08）
 *
 * 设置项只有**行为开关**，没有任何色值（配色走 P2-T04 的令牌，审美决定不在这里）。
 *
 * 每一项都带上下限，规范化函数负责：
 *   · 缺省/非法 → 回默认值（不抛异常，设置页不该因为一个坏值打不开）；
 *   · 越界 → 夹到边界（比如透明度 0 会让桌宠"看不见但还占着"，下限设 0.3）；
 *   · 只接受白名单里的键（渲染层递来的对象可能夹带别的字段，一律丢掉）。
 *
 * 本文件不碰库、不碰 electron，单元自检能直接调。
 */

/** 出场角色：只有这两只（更多角色要等主人给模型/立绘，属 DP-10） */
export const PET_CHARACTERS = ['anon', 'sakiko'] as const
export type PetCharacter = (typeof PET_CHARACTERS)[number]

/** 台词频率：两次气泡之间的秒数 */
export const QUOTE_INTERVAL_MIN = 30
export const QUOTE_INTERVAL_MAX = 600

/** 透明度下限：再低就"看不见但还在挡鼠标"，体验反而更差 */
export const PET_OPACITY_MIN = 0.3

/** 桌宠大小（窗口缩放）：0.7 ~ 1.5 倍 */
export const PET_SCALE_MIN = 0.7
export const PET_SCALE_MAX = 1.5

export interface PetSettings {
  /** 桌宠总开关：关掉之后窗口隐藏，主窗口功能不受影响 */
  enabled: boolean
  /** 出场角色 */
  character: PetCharacter
  /** 窗口缩放（1 = 创建时的默认尺寸 320×480） */
  scale: number
  /** 透明度 0.3~1 */
  opacity: number
  /** 是否置顶 */
  alwaysOnTop: boolean
  /** 是否穿透（点击穿过） */
  clickThrough: boolean
  /** 台词气泡：两次之间至少隔多少秒 */
  quoteIntervalSec: number
  /** 免打扰：开关 + 起止小时 */
  quietEnabled: boolean
  quietStart: number
  quietEnd: number
  /** 桌面陪伴（DP-07）：默认关，开了才提醒 */
  companionEnabled: boolean
  /** 久坐提醒间隔（分钟） */
  sitMinutes: number
  /** 喝水提醒间隔（分钟） */
  waterMinutes: number
  /** 两只互相吐槽（DP-09）：默认关，开了才可能冒 */
  banterEnabled: boolean
  /** 每小时最多几次（0 等于不说） */
  banterMaxPerHour: number
}

/** 互相吐槽的频率范围（0 = 永不出声） */
export const BANTER_PER_HOUR_MIN = 0
export const BANTER_PER_HOUR_MAX = 6

/** 陪伴提醒的间隔范围（分钟） */
export const SIT_MINUTES_MIN = 20
export const SIT_MINUTES_MAX = 180
export const WATER_MINUTES_MIN = 10
export const WATER_MINUTES_MAX = 180

/** 默认值（与 DP-04 里那些"写死的默认"保持一致） */
export const DEFAULT_PET_SETTINGS: PetSettings = {
  enabled: true,
  character: 'anon',
  scale: 1,
  opacity: 1,
  alwaysOnTop: true,
  clickThrough: false,
  quoteIntervalSec: 60,
  quietEnabled: true,
  quietStart: 23,
  quietEnd: 8,
  // 默认不打扰：陪伴提醒要主人自己开
  companionEnabled: false,
  sitMinutes: 50,
  waterMinutes: 45,
  // 互相吐槽是彩蛋，默认关着 —— 想听再去设置里打开
  banterEnabled: false,
  banterMaxPerHour: 2
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value
  if (value === '1' || value === 1) return true
  if (value === '0' || value === 0) return false
  return fallback
}

function asHour(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 23) return fallback
  return parsed
}

function asCharacter(value: unknown, fallback: PetCharacter): PetCharacter {
  return value === 'anon' || value === 'sakiko' ? value : fallback
}

/**
 * 把一份"可能缺项、可能是脏数据"的对象规范成完整设置。
 * `base` 是兜底基准（通常是当前设置或默认值）。
 */
export function normalizePetSettings(input: unknown, base: Partial<PetSettings> = DEFAULT_PET_SETTINGS): PetSettings {
  const merged: PetSettings = { ...DEFAULT_PET_SETTINGS, ...base }
  if (typeof input !== 'object' || input === null) return merged
  const raw = input as Record<string, unknown>

  return {
    enabled: 'enabled' in raw ? asBoolean(raw.enabled, merged.enabled) : merged.enabled,
    character: 'character' in raw ? asCharacter(raw.character, merged.character) : merged.character,
    scale:
      'scale' in raw
        ? Math.round(clampNumber(raw.scale, PET_SCALE_MIN, PET_SCALE_MAX, merged.scale) * 100) / 100
        : merged.scale,
    opacity:
      'opacity' in raw
        ? Math.round(clampNumber(raw.opacity, PET_OPACITY_MIN, 1, merged.opacity) * 100) / 100
        : merged.opacity,
    alwaysOnTop: 'alwaysOnTop' in raw ? asBoolean(raw.alwaysOnTop, merged.alwaysOnTop) : merged.alwaysOnTop,
    clickThrough: 'clickThrough' in raw ? asBoolean(raw.clickThrough, merged.clickThrough) : merged.clickThrough,
    quoteIntervalSec:
      'quoteIntervalSec' in raw
        ? Math.round(clampNumber(raw.quoteIntervalSec, QUOTE_INTERVAL_MIN, QUOTE_INTERVAL_MAX, merged.quoteIntervalSec))
        : merged.quoteIntervalSec,
    quietEnabled: 'quietEnabled' in raw ? asBoolean(raw.quietEnabled, merged.quietEnabled) : merged.quietEnabled,
    quietStart: 'quietStart' in raw ? asHour(raw.quietStart, merged.quietStart) : merged.quietStart,
    quietEnd: 'quietEnd' in raw ? asHour(raw.quietEnd, merged.quietEnd) : merged.quietEnd,
    companionEnabled:
      'companionEnabled' in raw ? asBoolean(raw.companionEnabled, merged.companionEnabled) : merged.companionEnabled,
    sitMinutes:
      'sitMinutes' in raw
        ? Math.round(clampNumber(raw.sitMinutes, SIT_MINUTES_MIN, SIT_MINUTES_MAX, merged.sitMinutes))
        : merged.sitMinutes,
    waterMinutes:
      'waterMinutes' in raw
        ? Math.round(clampNumber(raw.waterMinutes, WATER_MINUTES_MIN, WATER_MINUTES_MAX, merged.waterMinutes))
        : merged.waterMinutes,
    banterEnabled: 'banterEnabled' in raw ? asBoolean(raw.banterEnabled, merged.banterEnabled) : merged.banterEnabled,
    banterMaxPerHour:
      'banterMaxPerHour' in raw
        ? Math.round(clampNumber(raw.banterMaxPerHour, BANTER_PER_HOUR_MIN, BANTER_PER_HOUR_MAX, merged.banterMaxPerHour))
        : merged.banterMaxPerHour
  }
}

/** 设置页能改的键（白名单；patch 里其它键一律丢掉） */
export const PET_SETTING_KEYS: Array<keyof PetSettings> = [
  'enabled',
  'character',
  'scale',
  'opacity',
  'alwaysOnTop',
  'clickThrough',
  'quoteIntervalSec',
  'quietEnabled',
  'quietStart',
  'quietEnd',
  'companionEnabled',
  'sitMinutes',
  'waterMinutes',
  'banterEnabled',
  'banterMaxPerHour'
]

/** 从 patch 里挑出认得的键（其余的丢掉，不报错） */
export function pickPetSettingsPatch(input: unknown): Partial<PetSettings> {
  if (typeof input !== 'object' || input === null) return {}
  const raw = input as Record<string, unknown>
  const patch: Record<string, unknown> = {}
  for (const key of PET_SETTING_KEYS) {
    if (key in raw) patch[key] = raw[key]
  }
  return patch as Partial<PetSettings>
}

export type PetSettingsResult = { ok: true; settings: PetSettings } | { ok: false; error: string }
