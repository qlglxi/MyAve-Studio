/**
 * 帧窗口缓存（P3-T03 验收项「缓存生效」）
 *
 * 为什么还要缓存：帧图是现成的，解析一次其实只要一两毫秒；但界面翻页、反复点开同一条
 * 都会重新走一遍「查邻居 + 拼地址 + 逐张 stat」。缓存 5 分钟能把这部分全省掉，
 * 也让"第二次点击明显更快"这条验收有可测的东西（响应里带 cached 标志）。
 *
 * 边界：只在**同一进程、同一目录**里有效；主人换了帧图目录就 clear()。
 * 不会无限长 —— 超过上限先丢最早进来的那批。
 */
export const FRAMES_CACHE_TTL_MS = 5 * 60 * 1000

export const FRAMES_CACHE_MAX_ENTRIES = 200

export interface FramesCache<T> {
  get(key: number): { value: T; cached: true } | null
  set(key: number, value: T): void
  clear(): void
  size(): number
}

export interface FramesCacheOptions {
  ttlMs?: number
  maxEntries?: number
  now?: () => number
}

export function createFramesCache<T>(options: FramesCacheOptions = {}): FramesCache<T> {
  const ttlMs = options.ttlMs ?? FRAMES_CACHE_TTL_MS
  const maxEntries = options.maxEntries ?? FRAMES_CACHE_MAX_ENTRIES
  const now = options.now ?? (() => Date.now())
  const entries = new Map<number, { at: number; value: T }>()

  function prune(nowAt: number): void {
    for (const [key, entry] of entries) {
      if (nowAt - entry.at >= ttlMs) entries.delete(key)
    }
  }

  return {
    get(key: number): { value: T; cached: true } | null {
      const at = now()
      prune(at)
      const entry = entries.get(key)
      if (!entry) return null
      // 命中不算"用旧了"：TTL 按写入时间算，避免一点点翻页就让缓存永不过期
      return { value: entry.value, cached: true }
    },

    set(key: number, value: T): void {
      const at = now()
      prune(at)
      if (entries.size >= maxEntries && !entries.has(key)) {
        const oldest = entries.keys().next()
        if (!oldest.done) entries.delete(oldest.value)
      }
      entries.set(key, { at, value })
    },

    clear(): void {
      entries.clear()
    },

    size(): number {
      prune(now())
      return entries.size
    }
  }
}