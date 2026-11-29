/**
 * 用量持久化（P2-T14）
 *
 * 网关层的 `UsageCounter` **刻意不落库**（分层：网关不碰存）。这里负责把它的累计结果写进
 * settings 表里的一个固定键 `usage.stats`，让"重启之后用量还在"。
 *
 * 为什么用 settings 的一个键而不是新开一张表：
 *   · P1 定稿的 schema 是六表（`db/schema.sql` 是唯一真相源，Python 侧也读同一份），
 *     为了用量加表要动 schema 版本与两侧迁移 —— 收益不值这个风险；
 *   · 用量是**聚合值**（按配置 / 按日），条目数有界（配置 ≤ 8、日 ≤ 90 天），
 *     整段 JSON 存取足够，而且读取时能像别处一样逐项过白名单。
 *
 * 口径（P2-T14 的红线）：**不许把估算值伪装成精确值**。
 * 只要合计里掺过一条估算，`estimated` 就是 true，一路带到界面，界面必须注明"含估算"。
 */
import type { Database } from 'better-sqlite3'
import type { UsageSnapshot } from '../gateway/usage'

export const USAGE_STATS_KEY = 'usage.stats'
/** 只保留最近这么多天的按日聚合（更早的丢掉，避免这个键无限长大）。 */
export const USAGE_KEEP_DAYS = 90
/** JSON 结构版本（将来改结构时用来判断"要不要重算"）。 */
export const USAGE_FORMAT_VERSION = 1

/** 一个可累加的用量格子。 */
export interface UsageTotals {
  requests: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** 这个格子里掺过估算值 */
  estimated: boolean
  firstAt: number | null
  lastAt: number | null
}

/** 库里存的整段结构。 */
export interface UsageStats {
  version: number
  /** 按配置聚合（键是配置 id，或 `unknown` 表示当时的配置已经删了） */
  byConfig: Record<string, UsageTotals>
  /** 按日聚合（键是 YYYY-MM-DD，本地日期） */
  byDay: Record<string, UsageTotals>
  updatedAt: string | null
}

export function emptyTotals(): UsageTotals {
  return { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: false, firstAt: null, lastAt: null }
}

function isFiniteCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0
}

/** 校验一个格子（坏值一律按 0/false 处理，不让坏数据污染统计）。 */
export function sanitizeTotals(input: unknown): UsageTotals {
  if (!input || typeof input !== 'object') return emptyTotals()
  const raw = input as Record<string, unknown>
  const promptTokens = isFiniteCount(raw.promptTokens)
  const completionTokens = isFiniteCount(raw.completionTokens)
  return {
    requests: isFiniteCount(raw.requests),
    promptTokens,
    completionTokens,
    // 合计**自己算**，不信库里存的（存进去的和算出来的必须一致，不一致以算出来的为准）
    totalTokens: promptTokens + completionTokens,
    estimated: raw.estimated === true,
    firstAt: typeof raw.firstAt === 'number' && Number.isFinite(raw.firstAt) ? raw.firstAt : null,
    lastAt: typeof raw.lastAt === 'number' && Number.isFinite(raw.lastAt) ? raw.lastAt : null
  }
}

/** 本地日期（YYYY-MM-DD）—— 按日聚合用主人的本地日历，不用 UTC（否则晚上 8 点后会算到第二天）。 */
export function localDayKey(at: number): string {
  const date = new Date(at)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** 读整段（坏值逐项丢，不整块炸）。 */
export function readUsageStats(db: Database): UsageStats {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(USAGE_STATS_KEY) as { value: unknown } | undefined
  const empty: UsageStats = { version: USAGE_FORMAT_VERSION, byConfig: {}, byDay: {}, updatedAt: null }
  if (!row || typeof row.value !== 'string') return empty

  let parsed: unknown
  try {
    parsed = JSON.parse(String(row.value))
  } catch {
    return empty
  }
  if (!parsed || typeof parsed !== 'object') return empty
  const raw = parsed as Record<string, unknown>

  const byConfig: Record<string, UsageTotals> = {}
  if (raw.byConfig && typeof raw.byConfig === 'object') {
    for (const [key, value] of Object.entries(raw.byConfig as Record<string, unknown>)) {
      // 键：配置 id（c-xxxxxxxx）或 unknown / 旧值；长度限制一下，免得有人手塞一个巨长的键
      if (key.length === 0 || key.length > 64) continue
      byConfig[key] = sanitizeTotals(value)
    }
  }
  const byDay: Record<string, UsageTotals> = {}
  if (raw.byDay && typeof raw.byDay === 'object') {
    for (const [key, value] of Object.entries(raw.byDay as Record<string, unknown>)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue
      byDay[key] = sanitizeTotals(value)
    }
  }
  return {
    version: USAGE_FORMAT_VERSION,
    byConfig,
    byDay: pruneDays(byDay, USAGE_KEEP_DAYS),
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.length <= 40 ? raw.updatedAt : null
  }
}

/** 只留最近 N 天（按日期字符串排序即可，格式是零填充的）。 */
export function pruneDays(byDay: Record<string, UsageTotals>, keep: number): Record<string, UsageTotals> {
  const keys = Object.keys(byDay).sort()
  if (keys.length <= keep) return byDay
  const kept: Record<string, UsageTotals> = {}
  for (const key of keys.slice(keys.length - keep)) kept[key] = byDay[key] as UsageTotals
  return kept
}

/** 把一条记录累加进整段结构（纯函数：便于自检，也便于先累加再落库）。 */
export function accumulate(
  stats: UsageStats,
  record: { configId: string; promptTokens: number; completionTokens: number; estimated: boolean; at: number }
): UsageStats {
  const add = (totals: UsageTotals, at: number): UsageTotals => ({
    requests: totals.requests + 1,
    promptTokens: totals.promptTokens + Math.max(0, Math.round(record.promptTokens)),
    completionTokens: totals.completionTokens + Math.max(0, Math.round(record.completionTokens)),
    totalTokens:
      totals.totalTokens + Math.max(0, Math.round(record.promptTokens)) + Math.max(0, Math.round(record.completionTokens)),
    estimated: totals.estimated || record.estimated,
    firstAt: totals.firstAt === null ? at : Math.min(totals.firstAt, at),
    lastAt: totals.lastAt === null ? at : Math.max(totals.lastAt, at)
  })

  const configKey = record.configId.length > 0 && record.configId.length <= 64 ? record.configId : 'unknown'
  const dayKey = localDayKey(record.at)
  return {
    version: USAGE_FORMAT_VERSION,
    byConfig: { ...stats.byConfig, [configKey]: add(stats.byConfig[configKey] ?? emptyTotals(), record.at) },
    byDay: pruneDays({ ...stats.byDay, [dayKey]: add(stats.byDay[dayKey] ?? emptyTotals(), record.at) }, USAGE_KEEP_DAYS),
    updatedAt: new Date(record.at).toISOString()
  }
}

/** 写回库（整段替换）。 */
export function writeUsageStats(db: Database, stats: UsageStats): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(USAGE_STATS_KEY, JSON.stringify(stats))
}

/** 把库里的累计转成网关那套 Snapshot 形状（界面用的就是它）。 */
export function totalsToSnapshot(configId: string | null, totals: UsageTotals): UsageSnapshot {
  return {
    configId,
    requests: totals.requests,
    promptTokens: totals.promptTokens,
    completionTokens: totals.completionTokens,
    totalTokens: totals.totalTokens,
    estimated: totals.estimated,
    firstAt: totals.firstAt,
    lastAt: totals.lastAt
  }
}

/** 库里那段 → "全部配置合计"的快照（界面上"总计"那一行）。 */
export function overallSnapshot(stats: UsageStats): UsageSnapshot {
  const totals = Object.values(stats.byConfig).reduce<UsageTotals>((acc, item) => {
    return {
      requests: acc.requests + item.requests,
      promptTokens: acc.promptTokens + item.promptTokens,
      completionTokens: acc.completionTokens + item.completionTokens,
      totalTokens: acc.totalTokens + item.totalTokens,
      estimated: acc.estimated || item.estimated,
      firstAt: acc.firstAt === null ? item.firstAt : item.firstAt === null ? acc.firstAt : Math.min(acc.firstAt, item.firstAt),
      lastAt: acc.lastAt === null ? item.lastAt : item.lastAt === null ? acc.lastAt : Math.max(acc.lastAt, item.lastAt)
    }
  }, emptyTotals())
  return totalsToSnapshot(null, totals)
}

/** 单条配置的快照（没记录时是零值，不是 null —— 界面好渲染）。 */
export function configSnapshot(stats: UsageStats, configId: string): UsageSnapshot {
  return totalsToSnapshot(configId, stats.byConfig[configId] ?? emptyTotals())
}

/** 最近 N 天的按日快照（新的在前），给界面画"按日"那一列。 */
export function dailySnapshots(stats: UsageStats, days = 14): Array<{ day: string; snapshot: UsageSnapshot }> {
  return Object.keys(stats.byDay)
    .sort()
    .reverse()
    .slice(0, days)
    .map((day) => ({ day, snapshot: totalsToSnapshot(null, stats.byDay[day] as UsageTotals) }))
}
