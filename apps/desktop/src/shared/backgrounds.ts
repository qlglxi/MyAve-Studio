/**
 * 背景图管理的跨进程契约（P2-T06）
 *
 * 只放**常量 + 类型 + 纯字符串工具**，不放运行时代码（不碰 fs、不碰 electron）——
 * 这样 main / preload / renderer 三边引用的是同一份定义，而渲染层也拿不到任何"读文件"的能力。
 *
 * 关键设计：**渲染层从来看不到路径**。
 *   主进程递过来的只有两样东西：
 *     1. `ref`：一个**语义化标识**，形如 `builtin:mygo` / `custom:<sha256>.png` / `none`；
 *     2. `url`：一个**协议白名单地址**，形如 `myave-bg://image/<标识>`。
 *   路径字符串一个字节都不出主进程 —— 渲染层既表达不了"读哪个文件"，
 *   也伪造不出 `myave-bg://../../db/myave.db` 这种地址（主进程那边会拒绝，见 main/backgrounds/protocol.ts）。
 */

/** 两套内置默认图位的键。图本身由主人在 P6-T03 提供，未就绪时是"占位"而不是破图。 */
export const BUILTIN_BACKGROUND_KEYS = ['mygo', 'mujica'] as const
/** 一个内置图位键。 */
export type BuiltinBackgroundKey = (typeof BUILTIN_BACKGROUND_KEYS)[number]

/** 当前没有任何背景图（默认状态：界面保持干净的令牌底色）。 */
export const NO_BACKGROUND = 'none'

/** 自定义协议的 scheme。主进程注册、渲染层只能用它（见 main/backgrounds/protocol.ts）。 */
export const BACKGROUND_PROTOCOL = 'myave-bg'

/** 协议里的固定 host：路径只有 `/image/<标识>` 一种形状，别的一律拒绝。 */
export const BACKGROUND_PROTOCOL_HOST = 'image'

/** 默认内置图位的展示名（主人看得懂的大白话；界面上只用这一处）。 */
export const BUILTIN_BACKGROUND_LABELS: Record<BuiltinBackgroundKey, string> = {
  mygo: 'MyGO!!!!! · 白天',
  mujica: 'Ave Mujica · 黑夜'
}

/** 内置默认图位作为"没有更好选择"时的落点（P2-T08 三合一联动会用到它）。 */
export const DEFAULT_BUILTIN_KEY: BuiltinBackgroundKey = 'mygo'

/** 一个内置图位的文件名（唯一允许出现在内置目录里的两种名字，与 image.ts 的白名单一致）。 */
export function builtinFileName(key: BuiltinBackgroundKey): string {
  return `bg-${key}.png`
}

/** 内置图位的标识（存进 settings 的就是它）。 */
export function builtinRef(key: BuiltinBackgroundKey): string {
  return `builtin:${key}`
}

/** 导入图的标识（`custom:<sha256>.<ext>`）。 */
export function customRef(storedFileName: string): string {
  return `custom:${storedFileName}`
}

/** 是内置图位键吗。 */
export function isBuiltinBackgroundKey(value: unknown): value is BuiltinBackgroundKey {
  return value === 'mygo' || value === 'mujica'
}

/**
 * 解析后的背景图引用。
 * 三种形态都带 `ref`（统一的"标识字符串"），这样调用方不用为 `none` 写特殊情况 ——
 * 少一处特殊情况，就少一处"哪天有人忘了处理 none"。
 */
export type BackgroundRef =
  | { kind: 'none'; ref: string }
  | { kind: 'builtin'; key: BuiltinBackgroundKey; ref: string }
  | { kind: 'custom'; fileName: string; ref: string }

/**
 * 把标识解析成结构化引用。**认不出就返回 null**（不抛错、不兜底）：
 * 主进程那边靠它在写库前把关，库里的脏值也在读的时候被这一关挡下。
 */
export function parseBackgroundRef(value: unknown): BackgroundRef | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === NO_BACKGROUND) return { kind: 'none', ref: NO_BACKGROUND }
  if (text.startsWith('builtin:')) {
    const key = text.slice('builtin:'.length)
    return isBuiltinBackgroundKey(key) ? { kind: 'builtin', key, ref: builtinRef(key) } : null
  }
  if (text.startsWith('custom:')) {
    const fileName = text.slice('custom:'.length)
    return /^[0-9a-f]{64}\.(png|jpg|webp)$/.test(fileName) ? { kind: 'custom', fileName, ref: customRef(fileName) } : null
  }
  return null
}

/** 一个可选背景图的展示信息（主进程算好给渲染层看的东西）。 */
export interface BackgroundSlot {
  /** 语义化标识（存库 / 选中比较只用它） */
  ref: string
  /** 来源：内置图位 or 主人导入的图 */
  kind: 'builtin' | 'custom'
  /** 界面上显示的名字（内置是主题名；导入的是主人原来那个文件名） */
  label: string
  /** 图片能否取到。**false = 渲染层必须画占位，不许出破图、不许留空白** */
  available: boolean
  /** 取图片的协议地址；available=false 时是 null（渲染层拿不到任何地址可试） */
  url: string | null
  /** 原始像素宽（解不出来时为 null —— 那就说明这文件根本不是图，available 也会是 false） */
  naturalWidth: number | null
  /** 原始像素高 */
  naturalHeight: number | null
  /** 导入时间（ISO 字符串）；内置图位为 null */
  importedAt: string | null
  /** 这是主人导入的图时，显示给人看的文件体积（字节） */
  bytes: number | null
}

/** 渲染层看到的完整背景图状态。 */
export interface BackgroundState {
  /** 库里现存的选择（原样回报，不做美化；坏了就是 null，让界面能如实说） */
  stored: string | null
  /** 当前**实际生效**的标识（`none` = 用令牌底色；库里存了坏值时会落到这里的内置默认） */
  effective: string
  /** 可选背景图清单（两套内置图位恒在最前，然后是导入的图） */
  slots: BackgroundSlot[]
  /** 要不要给主人看一句解释（比如"上次选的图不在了"）。null = 没什么要说的 */
  notice: string | null
}

/** 写 / 导入 / 删除的返回回路。 */
export type BackgroundResult = { ok: true; state: BackgroundState } | { ok: false; error: string }
