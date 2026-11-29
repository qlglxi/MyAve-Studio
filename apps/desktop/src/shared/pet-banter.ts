/**
 * 两只桌宠互相吐槽（DP-09）的契约与选取规则
 *
 * 这是主人点名要的私心彩蛋，但**默认必须克制**：
 *   · 台词池里的每一条都是**原创二创**，不是官方台词（JSON 里也有 _note 说明）；
 *   · 频率上限默认 2 次/小时，可在设置里关到 0；
 *   · 关掉之后**连台词池都不加载**（零读取、零触发）。
 *
 * 本文件不碰 fs、不碰 electron，单元自检直接调。
 */

import type { PetCharacter } from './pet-settings'

/** 触发场景 */
export type BanterScene = 'idle' | 'task-done' | 'hourly' | 'late-night'

export const BANTER_SCENES: readonly BanterScene[] = ['idle', 'task-done', 'hourly', 'late-night']

/** 一条互怼（两句：先说的 + 接话的） */
export interface BanterLine {
  id: string
  scene: BanterScene
  from: PetCharacter
  to: PetCharacter
  fromLine: string
  toLine: string
}

/** 每小时最多几次（默认 2；上限 6 —— 再多就烦人了） */
export const BANTER_MAX_PER_HOUR_DEFAULT = 2
export const BANTER_MAX_PER_HOUR_MAX = 6

/** 单句长度上限（防止有人往池里塞一整段） */
const MAX_LINE_CHARS = 80

function isScene(value: unknown): value is BanterScene {
  return typeof value === 'string' && (BANTER_SCENES as readonly string[]).includes(value)
}

function isCharacter(value: unknown): value is PetCharacter {
  return value === 'anon' || value === 'sakiko'
}

/**
 * 解析台词池：坏条目**逐条丢弃**（不因为一条坏数据让整池作废），并保证每条都有 id/场景/双方/两句话。
 * 返回的数组顺序保持文件里的顺序（测试与人工核对都方便）。
 */
export function parseBanters(input: unknown): BanterLine[] {
  const root = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : null
  const list = root && Array.isArray(root.banters) ? root.banters : []
  const seen = new Set<string>()
  const result: BanterLine[] = []
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue
    const raw = item as Record<string, unknown>
    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (id === '' || seen.has(id)) continue
    if (!isScene(raw.scene) || !isCharacter(raw.from) || !isCharacter(raw.to)) continue
    if (raw.from === raw.to) continue
    const fromLine = typeof raw.fromLine === 'string' ? raw.fromLine.trim() : ''
    const toLine = typeof raw.toLine === 'string' ? raw.toLine.trim() : ''
    if (fromLine === '' || toLine === '') continue
    if (fromLine.length > MAX_LINE_CHARS || toLine.length > MAX_LINE_CHARS) continue
    seen.add(id)
    result.push({ id, scene: raw.scene, from: raw.from, to: raw.to, fromLine, toLine })
  }
  return result
}

/** 按场景挑一条；没有这个场景的就返回 null（**不拿别的场景凑数**） */
export function pickBanter(
  pool: readonly BanterLine[],
  scene: BanterScene,
  random: () => number = Math.random
): BanterLine | null {
  const candidates = pool.filter((item) => item.scene === scene)
  if (candidates.length === 0) return null
  const index = Math.floor(random() * candidates.length)
  return candidates[Math.max(0, Math.min(candidates.length - 1, index))] ?? null
}

/**
 * 现在这个点算哪个场景。
 * 23 点之后算深夜；整点（分钟 = 0）算 hourly；其余时刻返回 null（不硬凑触发）。
 */
export function sceneForNow(date: Date): BanterScene | null {
  const hour = date.getHours()
  if (hour >= 23 || hour < 6) return 'late-night'
  if (date.getMinutes() === 0) return 'hourly'
  return null
}

/**
 * 滑动窗口限流：一小时内最多 N 次。
 * 关到 0 = 永不出声（与"一键关闭"等价）。
 */
export function createBanterLimiter(maxPerHour: number) {
  const limit = Math.max(0, Math.floor(maxPerHour))
  let stamps: number[] = []

  return {
    /** 现在能不能说；能说就**顺手记账**（不会出现"问了不记"导致超发） */
    tryTake(nowMs: number): boolean {
      if (limit === 0) return false
      const windowStart = nowMs - 60 * 60 * 1000
      stamps = stamps.filter((value) => value > windowStart)
      if (stamps.length >= limit) return false
      stamps.push(nowMs)
      return true
    },
    /** 当前窗口内已经说了几次（设置页/日志用） */
    count(nowMs: number): number {
      const windowStart = nowMs - 60 * 60 * 1000
      stamps = stamps.filter((value) => value > windowStart)
      return stamps.length
    },
    reset(): void {
      stamps = []
    }
  }
}
