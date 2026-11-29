/**
 * 桌宠 · 位置与大小记忆（DP-01）
 *
 * 职责：把桌宠窗口的**位置与大小**存进 settings 表（键名 `pet.window.*`），下次启动贴回去；
 * 换过显示器 / 拔过扩展屏导致保存的坐标落在可见区域之外时，回落到主屏右下角（不许报错、不许跑到屏幕外）。
 *
 * 边界（照 docs/arch/01-layering.md）：
 *  - 这是**壳层**的文件：它 import electron 的 `screen`（多显示器判断必须问系统）与数据层的读写函数。
 *    数据层自己不 import electron —— 路径与句柄都由壳层递进去。
 *  - **位置写在主进程侧**：窗口 move/resize 时防抖写库。
 *    DP-01 红线：不为此新增任何 IPC 通道（渲染层无权知道桌宠在哪，更不该能改）。
 *  - 键名固定四个：`pet.window.x` / `pet.window.y` / `pet.window.w` / `pet.window.h`。
 */
import { screen } from 'electron'
import type { Display, Rectangle } from 'electron'
import type { Database as DatabaseType } from 'better-sqlite3'
import { readSetting, writeSetting } from '@main/data'

/** settings 表的四个键名（固定，DP-01 定稿） */
export const PET_SETTING_KEYS = {
  x: 'pet.window.x',
  y: 'pet.window.y',
  w: 'pet.window.w',
  h: 'pet.window.h'
} as const

/** 桌宠默认大小（DP-01 定稿 320x480；主人在验收时可以要求改，改这里一处即可） */
export const PET_DEFAULT_SIZE = { width: 320, height: 480 } as const

/** 默认位置离屏幕 workArea 边缘的边距（右下角留 24px） */
export const PET_SCREEN_MARGIN = 24

/** 写入的防抖时长：拖动过程中每动一下都写库太吵，停手 300ms 再写一次 */
export const PET_SAVE_DEBOUNCE_MS = 300

/** 合法尺寸范围：防止库里被塞进荒唐的值（例如 0 或 99999）把窗口搞成一条线 */
export const PET_MIN_SIZE = { width: 160, height: 200 } as const
export const PET_MAX_SIZE = { width: 1200, height: 1600 } as const

/** 窗口的矩形（与 electron 的 Rectangle 同构，这里显式声明免得依赖 electron 类型到处传） */
export interface PetBounds {
  x: number
  y: number
  width: number
  height: number
}

/** 解析出来的落点：用了哪个 bounds、是不是回落、当时屏幕情况。 */
export interface ResolvedPetBounds {
  /** 最终要用的 bounds */
  bounds: PetBounds
  /** 来源：saved=按保存值（可能被屏幕内夹紧）/ default=没有保存值 / fallback=保存值不在任何屏幕内 */
  source: 'saved' | 'default' | 'fallback'
  /** 从 settings 表读到的原始值（没有就是 null） */
  saved: PetBounds | null
  /** 落在哪块屏幕上（屏幕 id + 分辨率 + workArea），用于冒烟日志 */
  display: { id: number; label: string; workArea: Rectangle }
  /** 保存值到过的屏幕（回落时用来解释"人跑到哪儿去了"） */
  savedDisplay: { id: number; label: string } | null
}

/** 屏幕 0 的主屏（electron 的 getPrimaryDisplay 一定返回一个，不会 null） */
function primaryDisplay(): Display {
  return screen.getPrimaryDisplay()
}

/** 屏幕的简述（冒烟日志用：`id=2528732444 1920x1040 @0,0`） */
export function describeDisplay(display: Display): string {
  const wa = display.workArea
  return `id=${display.id} ${wa.width}x${wa.height} @${wa.x},${wa.y}`
}

/**
 * 整块窗口是否落在某块屏幕的 workArea 里。
 * 用"整块可见"而不是"有交集"：一半在屏幕外的桌宠等于坏了，不如直接自愈回右下角。
 */
export function boundsVisibleOn(display: Display, bounds: PetBounds): boolean {
  const wa = display.workArea
  return (
    bounds.x >= wa.x &&
    bounds.y >= wa.y &&
    bounds.x + bounds.width <= wa.x + wa.width &&
    bounds.y + bounds.height <= wa.y + wa.height
  )
}

/** 这个 bounds 落在哪块屏幕上（不在任何屏幕上返回 null） */
export function displayContaining(bounds: PetBounds): Display | null {
  for (const display of screen.getAllDisplays()) {
    if (boundsVisibleOn(display, bounds)) return display
  }
  return null
}

/** 主屏右下角（留 PET_SCREEN_MARGIN 边距）——越界时的落点 */
export function bottomRightOfPrimary(size: { width: number; height: number }): PetBounds & {
  display: Display
} {
  const display = primaryDisplay()
  const wa = display.workArea
  return {
    x: Math.round(wa.x + wa.width - size.width - PET_SCREEN_MARGIN),
    y: Math.round(wa.y + wa.height - size.height - PET_SCREEN_MARGIN),
    width: size.width,
    height: size.height,
    display
  }
}

/** 默认落点（第一次启动：主屏右下角，默认尺寸） */
export function defaultPetBounds(): PetBounds {
  const { x, y, width, height } = bottomRightOfPrimary(PET_DEFAULT_SIZE)
  return { x, y, width, height }
}

/** 把尺寸夹进合法范围（库里的脏值不让它上屏） */
function clampSize(width: unknown, height: unknown): { width: number; height: number } {
  const asNumber = (value: unknown, fallback: number): number => {
    const n = typeof value === 'number' ? value : Number(value)
    return Number.isFinite(n) ? Math.round(n) : fallback
  }
  const w = Math.min(Math.max(asNumber(width, PET_DEFAULT_SIZE.width), PET_MIN_SIZE.width), PET_MAX_SIZE.width)
  const h = Math.min(
    Math.max(asNumber(height, PET_DEFAULT_SIZE.height), PET_MIN_SIZE.height),
    PET_MAX_SIZE.height
  )
  return { width: w, height: h }
}

/** 从 settings 表读出上次的 bounds。任何一个键缺失 / 不是数字 → 视为"没有保存过"（返回 null）。 */
export function readSavedPetBounds(db: DatabaseType): PetBounds | null {
  const raw = {
    x: readSetting(db, PET_SETTING_KEYS.x),
    y: readSetting(db, PET_SETTING_KEYS.y),
    w: readSetting(db, PET_SETTING_KEYS.w),
    h: readSetting(db, PET_SETTING_KEYS.h)
  }
  const nums = [raw.x, raw.y, raw.w, raw.h].map((v) => (v === null ? Number.NaN : Number(v)))
  if (nums.some((n) => !Number.isFinite(n))) return null
  const [x, y, w, h] = nums
  const size = clampSize(w, h)
  return { x: Math.round(x), y: Math.round(y), width: size.width, height: size.height }
}

/** 把 bounds 写回 settings 表（四个键一次写完；越界键名会被数据层抛错拦下） */
export function writeSavedPetBounds(db: DatabaseType, bounds: PetBounds): void {
  writeSetting(db, PET_SETTING_KEYS.x, String(Math.round(bounds.x)))
  writeSetting(db, PET_SETTING_KEYS.y, String(Math.round(bounds.y)))
  writeSetting(db, PET_SETTING_KEYS.w, String(Math.round(bounds.width)))
  writeSetting(db, PET_SETTING_KEYS.h, String(Math.round(bounds.height)))
}

/**
 * 挑一个能用的落点：
 *   1. 库里没存过 → 主屏右下角（source=default）；
 *   2. 存过且整块落在某块屏幕的 workArea 里 → 直接用（source=saved）；
 *   3. 存过但不在任何屏幕里（换显示器 / 拔扩展屏 / 库里被改成 99999）→ 主屏右下角（source=fallback）。
 * **任何情况都不抛错**：位置问题绝不能让应用起不来。
 */
export function resolvePetBounds(db: DatabaseType | null): ResolvedPetBounds {
  const saved = db ? readSavedPetBounds(db) : null

  if (saved) {
    const hit = displayContaining(saved)
    if (hit) {
      return {
        bounds: saved,
        source: 'saved',
        saved,
        display: { id: hit.id, label: describeDisplay(hit), workArea: hit.workArea },
        savedDisplay: { id: hit.id, label: describeDisplay(hit) }
      }
    }
    const fallback = bottomRightOfPrimary({ width: saved.width, height: saved.height })
    const primary = primaryDisplay()
    const savedOn =
      screen
        .getAllDisplays()
        .find((d) => saved.x >= d.bounds.x && saved.x < d.bounds.x + d.bounds.width) ?? null
    return {
      bounds: { x: fallback.x, y: fallback.y, width: fallback.width, height: fallback.height },
      source: 'fallback',
      saved,
      display: { id: primary.id, label: describeDisplay(primary), workArea: primary.workArea },
      savedDisplay: savedOn ? { id: savedOn.id, label: describeDisplay(savedOn) } : null
    }
  }

  const def = defaultPetBounds()
  const primary = primaryDisplay()
  return {
    bounds: def,
    source: 'default',
    saved: null,
    display: { id: primary.id, label: describeDisplay(primary), workArea: primary.workArea },
    savedDisplay: null
  }
}

/**
 * 防抖保存器：窗口 move/resize 每动一次就调 `schedule(bounds)`，停手 300ms 后写一次库；
 * `flush()` 立刻落盘（关窗前 / 自检里用）。
 * 写库失败只记 stderr，不抛 —— 位置存不住最多是下次回到默认位置，不该影响关窗流程。
 */
export interface PetBoundsSaver {
  schedule: (bounds: PetBounds) => void
  flush: () => boolean
  /** 有没有还没落盘的改动 */
  pending: () => boolean
  dispose: () => void
}

export function createPetBoundsSaver(
  db: DatabaseType | null,
  options: { debounceMs?: number; onError?: (message: string) => void } = {}
): PetBoundsSaver {
  const debounceMs = options.debounceMs ?? PET_SAVE_DEBOUNCE_MS
  const onError = options.onError ?? ((message: string) => process.stderr.write(message))
  let timer: NodeJS.Timeout | null = null
  let latest: PetBounds | null = null

  const writeNow = (): boolean => {
    if (!db || !latest) return false
    try {
      writeSavedPetBounds(db, latest)
      latest = null
      return true
    } catch (err: unknown) {
      onError(`[pet] 位置写库失败：${err instanceof Error ? err.message : String(err)}\n`)
      return false
    }
  }

  return {
    schedule: (bounds: PetBounds): void => {
      latest = bounds
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        writeNow()
      }, debounceMs)
    },
    flush: (): boolean => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      return writeNow()
    },
    pending: (): boolean => timer !== null,
    dispose: (): void => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      latest = null
    }
  }
}
