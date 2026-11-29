/**
 * 两只桌宠互相吐槽（DP-09）的主进程调度
 *
 * 触发只有三种（任务书 scope）：
 *   · **整点 / 深夜**：定时 tick 里看时间；
 *   · **任务完成**：工作台画完一张时调 `notifyTaskDone()`；
 *   · **长时间无操作**：tick 时看「距最后一次输入多久」。
 *
 * 频率与开关：
 *   · 一小时内最多 N 次（默认 2，设置里可调，0 = 不说）；
 *   · **关掉之后连台词池都不读** —— `isEnabled()` 为 false 时直接返回，池子保持 null。
 *
 * 本文件不 import electron：文件读取、发送、时钟全部注入，单测喂假实现。
 */
import { existsSync, readFileSync } from 'node:fs'
import { createBanterLimiter, parseBanters, pickBanter, sceneForNow } from '@shared/pet-banter'
import type { BanterLine, BanterScene } from '@shared/pet-banter'

/** 多久没输入算"长时间无操作"：30 分钟 */
export const IDLE_AFTER_MS = 30 * 60 * 1000

export interface BanterDeps {
  /** 台词池路径（null = 还没准备好，这一轮什么都不做） */
  poolFile: () => string | null
  /** 开关（设置页那个「两只互相吐槽」） */
  isEnabled: () => boolean
  /** 每小时上限 */
  maxPerHour: () => number
  /** 把一条互怼推给桌宠（渲染层负责分两句冒） */
  send: (line: BanterLine) => void
  /** 最后一次用户输入的时间戳（毫秒） */
  lastInteraction: () => number
  now?: () => number
  setIntervalFn?: (fn: () => void, ms: number) => unknown
  clearIntervalFn?: (handle: unknown) => void
  /** tick 间隔（默认 60 秒；自检可传小值） */
  tickMs?: number
}

export interface BanterScheduler {
  start: () => void
  stop: () => void
  /** 任务画完时调（这就是"任务完成"那一类触发） */
  notifyTaskDone: () => BanterLine | null
  /** 跑一次判定（探针/自检直接调） */
  tick: () => BanterLine | null
  /** 池子里有多少条（没加载就是 0；给界面/日志核对） */
  poolSize: () => number
}

export function createBanterScheduler(deps: BanterDeps): BanterScheduler {
  const now = deps.now ?? (() => Date.now())
  let pool: BanterLine[] | null = null
  let limiter = createBanterLimiter(deps.maxPerHour())
  let limiterLimit = deps.maxPerHour()
  let timer: unknown = null

  function ensurePool(): BanterLine[] | null {
    if (!deps.isEnabled()) {
      // 关着就**不读文件**（任务书：关闭状态零触发、不加载台词池）
      pool = null
      return null
    }
    if (pool !== null) return pool
    const file = deps.poolFile()
    if (file === null || !existsSync(file)) return null
    try {
      pool = parseBanters(JSON.parse(readFileSync(file, 'utf8')))
    } catch {
      pool = []
    }
    return pool
  }

  /** 设置改了上限之后要重建限流器（否则改了不生效） */
  function syncLimit(): void {
    const next = deps.maxPerHour()
    if (next !== limiterLimit) {
      limiterLimit = next
      limiter = createBanterLimiter(next)
    }
  }

  function say(scene: BanterScene): BanterLine | null {
    const lines = ensurePool()
    if (lines === null || lines.length === 0) return null
    syncLimit()
    if (!limiter.tryTake(now())) return null
    const picked = pickBanter(lines, scene)
    if (!picked) return null
    try {
      deps.send(picked)
    } catch {
      // 推不出去（桌宠窗口没了之类）不该影响主流程
    }
    return picked
  }

  return {
    start(): void {
      if (timer !== null) return
      const every = deps.tickMs ?? 60_000
      const schedule = deps.setIntervalFn ?? ((fn: () => void, ms: number) => setInterval(fn, ms))
      timer = schedule(() => {
        this.tick()
      }, every)
    },

    stop(): void {
      if (timer === null) return
      const cancel = deps.clearIntervalFn ?? ((handle: unknown) => clearInterval(handle as NodeJS.Timeout))
      cancel(timer)
      timer = null
    },

    notifyTaskDone(): BanterLine | null {
      return say('task-done')
    },

    tick(): BanterLine | null {
      if (!deps.isEnabled()) return null
      const at = now()
      const date = new Date(at)

      // 优先看时间点（整点 / 深夜）；都不占的话再看"闲着多久了"
      const scene = sceneForNow(date)
      if (scene !== null) return say(scene)

      if (at - deps.lastInteraction() >= IDLE_AFTER_MS) return say('idle')
      return null
    },

    poolSize(): number {
      return pool?.length ?? 0
    }
  }
}
