/**
 * 桌面陪伴的提醒调度（DP-07）
 *
 * 一个很朴素的调度器：每 30 秒看一眼"到点没"。
 *
 * 五条规矩：
 *   1. **默认不打扰**：设置里 `companionEnabled` 关着时，tick 里第一句就 return，
 *      不建计时器场景、不累加、不写日志 —— 关掉就不该有后台噪音；
 *   2. **免打扰时段零提醒**：复用 `pet:quiet.*`（与台词气泡同一套），时段内直接跳过，
 *      **但也不重置计时** —— 否则一进免打扰就被清零，出来后又得等一整个间隔；
 *   3. **提醒只走桌宠气泡**，不弹系统通知、不抢焦点（任务书 forbidden：不强制打断）；
 *   4. 每条提醒之间还有 5 分钟冷却，避免"刚说过又说"；
 *   5. 用户点一下气泡就算"我知道"了（ack），对应那条计时从这里重新开始。
 *
 * 不做任何使用数据采集/上传：这里只有内存里的两个时间戳。
 */
import type { Database } from 'better-sqlite3'
import type { BrowserWindow } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import {
  DEFAULT_SIT_MINUTES,
  DEFAULT_WATER_MINUTES,
  isReminderDue,
  REMINDER_COOLDOWN_MS,
  reminderMessage
} from '@shared/pet-companion'
import type { ReminderKind } from '@shared/pet-companion'
import { isQuietTime } from '@shared/pet-quotes'
import { readPetSettings } from '../data/pet-settings'
import { readQuietHours } from './quotes'

/** 多久检查一次（30 秒；提醒本身是分钟级的，不需要更密） */
const TICK_MS = 30_000

export interface ReminderSchedulerOptions {
  db: Database
  /** 拿桌宠窗口（可能为 null：窗口关了就不提醒） */
  getWindow: () => BrowserWindow | null
  /** 计时来源（自检注入） */
  now?: () => number
}

export interface ReminderScheduler {
  /** 开始计时（幂等：重复调用不会叠计时器） */
  start: () => void
  /** 停下并清空（关掉应用 / 自检收尾） */
  stop: () => void
  /** 用户点了气泡：这条提醒从头计时 */
  acknowledge: (kind: ReminderKind) => void
  /** 自检用：现在的计时状态 */
  snapshot: () => { sitLastAt: number | null; waterLastAt: number | null; startedAt: number }
  /** 自检用：立刻跑一次检查（不依赖真实计时器） */
  tick: () => void
}

export function createReminderScheduler(options: ReminderSchedulerOptions): ReminderScheduler {
  const now = options.now ?? (() => Date.now())
  const startedAt = now()
  let sitLastAt: number | null = null
  let waterLastAt: number | null = null
  let lastAnyAt: number | null = null
  let timer: NodeJS.Timeout | null = null

  function remind(kind: ReminderKind, settings: ReturnType<typeof readPetSettings>): boolean {
    const win = options.getWindow()
    if (!win || win.isDestroyed()) return false
    const message = reminderMessage(kind, settings.character)
    win.webContents.send(IpcChannel.PetCompanion, message)
    return true
  }

  function tick(): void {
    let settings
    try {
      settings = readPetSettings(options.db)
    } catch {
      return
    }
    // 1) 没开就不做事（连免打扰都不用判）
    if (!settings.companionEnabled) return

    // 2) 免打扰时段：不提醒，也不重置计时
    try {
      if (isQuietTime(new Date(now()), readQuietHours(options.db))) return
    } catch {
      // 读不到免打扰设置就按"不在时段内"处理，别因为设置坏了就不提醒
    }

    const current = now()
    // 3) 全局冷却：任何一条刚提醒过，就先等等
    if (lastAnyAt !== null && current - lastAnyAt < REMINDER_COOLDOWN_MS) return

    const sitInterval = Math.max(1, settings.sitMinutes || DEFAULT_SIT_MINUTES) * 60_000
    const waterInterval = Math.max(1, settings.waterMinutes || DEFAULT_WATER_MINUTES) * 60_000

    // 4) 优先喝水（坐着不动更容易忘喝水），其次久坐
    if (isReminderDue({ now: current, lastAt: waterLastAt, startedAt, intervalMs: waterInterval })) {
      if (remind('water', settings)) {
        waterLastAt = current
        lastAnyAt = current
      }
      return
    }
    if (isReminderDue({ now: current, lastAt: sitLastAt, startedAt, intervalMs: sitInterval })) {
      if (remind('sit', settings)) {
        sitLastAt = current
        lastAnyAt = current
      }
    }
  }

  return {
    start(): void {
      if (timer !== null) return
      timer = setInterval(tick, TICK_MS)
      // 别让这个计时器拖住进程退出
      timer.unref?.()
    },
    stop(): void {
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
    },
    acknowledge(kind: ReminderKind): void {
      const current = now()
      if (kind === 'sit') sitLastAt = current
      else waterLastAt = current
    },
    snapshot: () => ({ sitLastAt, waterLastAt, startedAt }),
    tick
  }
}
