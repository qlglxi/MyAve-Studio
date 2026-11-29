/**
 * 桌宠台词气泡的契约（DP-04）
 *
 * 只有类型与"免打扰"的纯逻辑：
 *   · 气泡里那一句话**只能来自台词库**（按 character_id 抽）—— 抽不到就静默，绝不编；
 *   · 免打扰时段内不冒泡（默认 23:00~08:00，可在设置里改）。
 *
 * 本文件不碰库、不碰 electron，单元自检能直接调 `isQuietTime` 这类函数。
 */

/** 一条气泡台词（都来自 lines 表，`lineId` 用来跳回台词库那一条） */
export interface PetQuote {
  lineId: number
  text: string
  /** 说话的角色名（与桌宠是不是同一个角色，由主进程保证） */
  characterName: string
  series: string
  episodeNo: number
  startMs: number | null
}

/** 免打扰设置 */
export interface QuietHours {
  enabled: boolean
  /** 0~23，含 */
  startHour: number
  /** 0~23，不含（跨零点就 start > end） */
  endHour: number
}

/** 默认免打扰：晚上 11 点到早上 8 点（主人要改就改设置，不用改代码） */
export const DEFAULT_QUIET_HOURS: QuietHours = { enabled: true, startHour: 23, endHour: 8 }

/**
 * 现在是不是免打扰时段。
 * 支持跨零点（start > end）：比如 23~8 表示 23:00–23:59 与 00:00–07:59 都静默。
 * `start === end` 视为"全天不静默"（等价于没有区间）。
 */
export function isQuietTime(now: Date, quiet: QuietHours): boolean {
  if (!quiet.enabled) return false
  const start = Math.min(23, Math.max(0, Math.floor(quiet.startHour)))
  const end = Math.min(23, Math.max(0, Math.floor(quiet.endHour)))
  if (start === end) return false
  const hour = now.getHours()
  if (start < end) return hour >= start && hour < end
  return hour >= start || hour < end
}

/** 冷却时间：两次冒泡之间至少隔这么久（默认低频率，别烦人） */
export const QUOTE_COOLDOWN_MS = 45_000
/** 气泡在屏幕上停留多久（毫秒） */
export const QUOTE_VISIBLE_MS = 9_000
/** 记住最近多少条，避免同一句连播 */
export const RECENT_QUOTE_MEMORY = 20

/** 该不该冒泡：免打扰优先，其次冷却 */
export function shouldShowQuote(now: Date, quiet: QuietHours, lastShownAt: number | null): boolean {
  if (isQuietTime(now, quiet)) return false
  if (lastShownAt === null) return true
  return now.getTime() - lastShownAt >= QUOTE_COOLDOWN_MS
}

/** 主进程回给桌宠的一条结果 */
export type PetQuoteResult =
  | {
      ok: true
      /** null = 台词库里没有这个角色的台词（必须静默，不许编一句） */
      quote: PetQuote | null
      /** 现在是不是免打扰时段（界面上可以显示"静默中"，也可以什么都不显示） */
      quiet: boolean
      /** 为什么没有台词（给日志/界面解释用）；有台词时为 null */
      reason: string | null
    }
  | { ok: false; error: string }
