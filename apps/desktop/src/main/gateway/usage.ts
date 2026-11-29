/**
 * 网关层 · 用量统计（P2-T14 的数据来源）
 *
 * 红线：**不许把估算值伪装成精确值**。服务端给了 usage 就原样记；没给才估算，
 * 并且把 `estimated: true` 一路带到界面（界面必须注明"估算口径"）。
 *
 * 本层不落库：内存累计 + 交回 main 去持久化（分层依据 docs/arch/01-layering.md）。
 */

/** 一条用量记录（一次成功的聊天请求 = 一条） */
export interface UsageRecord {
  configId: string
  promptTokens: number
  completionTokens: number
  /** true = 这些数字是本地估算的，不是服务端报的 */
  estimated: boolean
  at: number
}

/** 给界面看的聚合结果 */
export interface UsageSnapshot {
  /** 为 null 表示"全部配置加一起" */
  configId: string | null
  requests: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** 只要合计里掺了一条估算，这里就是 true —— 界面必须据此注明口径 */
  estimated: boolean
  firstAt: number | null
  lastAt: number | null
}

export interface UsageCounter {
  record: (record: Omit<UsageRecord, 'at'> & { at?: number }) => void
  snapshot: (configId?: string | null) => UsageSnapshot
  reset: () => void
}

export interface UsageCounterOptions {
  now?: () => number
  /** @deprecated 明细已不保留；累计值按配置聚合，此选项不再限制累计量。 */
  maxRecords?: number
}

/** 建一个内存用量计数器 */
export function createUsageCounter(options: UsageCounterOptions = {}): UsageCounter {
  const now = options.now ?? (() => Date.now())
  const totals = new Map<string | null, UsageSnapshot>()
  const empty = (configId: string | null): UsageSnapshot => ({
    configId, requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0,
    estimated: false, firstAt: null, lastAt: null
  })

  return {
    record(input): void {
      const record: UsageRecord = {
        configId: input.configId,
        promptTokens: Math.max(0, Math.round(input.promptTokens)),
        completionTokens: Math.max(0, Math.round(input.completionTokens)),
        estimated: Boolean(input.estimated),
        at: input.at ?? now()
      }
      for (const configId of [null, record.configId]) {
        const total = totals.get(configId) ?? empty(configId)
        total.requests += 1
        total.promptTokens += record.promptTokens
        total.completionTokens += record.completionTokens
        total.totalTokens = total.promptTokens + total.completionTokens
        total.estimated ||= record.estimated
        total.firstAt = total.firstAt === null ? record.at : Math.min(total.firstAt, record.at)
        total.lastAt = total.lastAt === null ? record.at : Math.max(total.lastAt, record.at)
        totals.set(configId, total)
      }
    },

    snapshot(configId = null): UsageSnapshot {
      return { ...(totals.get(configId) ?? empty(configId)) }
    },

    reset(): void {
      totals.clear()
    }
  }
}
