/**
 * 背景音乐管理的跨进程契约（P2-T07）
 *
 * 和背景图（shared/backgrounds.ts）一个规矩：
 *   渲染层从来看不到路径与文件名，只能拿两样东西 ——
 *     1. `ref`：语义化标识（`builtin:mygo` / `custom:<sha256>.mp3` / `none`）；
 *     2. `url`：协议白名单地址（`myave-audio://track/<标识>`）。
 * 路径一个字节都不出主进程；渲染层也伪造不出 `myave-audio://track/../../db/myave.db`。
 *
 * PRD 原文（docs/prd_extracted.txt:71）：音乐支持 **mp3 / wav / flac**；
 * 损坏或不可解码的文件要"给出提示并跳过，不影响主题切换" ——
 * 所以下面每一处 `available:false` 都是界面必须画提示、而不是静默略过的信号。
 */

/** 两套内置默认音乐位的键。曲子由主人选（P6-T04），未就绪时是"空位"而不是假音乐。 */
export const BUILTIN_AUDIO_KEYS = ['mygo', 'mujica'] as const
/** 一个内置音乐位键。 */
export type BuiltinAudioKey = (typeof BUILTIN_AUDIO_KEYS)[number]

/** 当前没有选中任何音乐。 */
export const NO_AUDIO = 'none'

/** 音频自定义协议的 scheme。主进程注册、渲染层只能用它（见 main/audio/protocol.ts）。 */
export const AUDIO_PROTOCOL = 'myave-audio'

/** 协议里的固定 host：路径只有 `/track/<标识>` 一种形状。 */
export const AUDIO_PROTOCOL_HOST = 'track'

/** 允许导入的音频扩展名（PRD：mp3 / wav / flac）。 */
export const KEPT_AUDIO_EXTENSIONS = ['mp3', 'wav', 'flac'] as const
/** 一个音频扩展名。 */
export type KeptAudioExtension = (typeof KEPT_AUDIO_EXTENSIONS)[number]

/** 认出来的容器格式名。 */
export type AudioFormat = 'mp3' | 'wav' | 'flac'

/** 导入体积上限：50MB。一首无损 flac 通常 20~40MB，够用；又不至于一次误点把盘写满。 */
export const MAX_AUDIO_BYTES = 50 * 1024 * 1024

/** 默认内置音乐位的展示名。 */
export const BUILTIN_AUDIO_LABELS: Record<BuiltinAudioKey, string> = {
  mygo: 'MyGO!!!!! · 白天',
  mujica: 'Ave Mujica · 黑夜'
}

/** 没有更好选择时的落点（P2-T08 三合一联动会用到它）。 */
export const DEFAULT_BUILTIN_AUDIO_KEY: BuiltinAudioKey = 'mygo'

/**
 * 一个内置音乐位的候选文件名，**按优先级**。
 * 为什么是列表：主人出曲子时可能是 mp3、也可能是 wav / flac，
 * 让代码去猜"哪个扩展名"不现实 —— 三个都试一遍，命中哪个用哪个（前面优先）。
 */
export function builtinAudioFileNames(key: BuiltinAudioKey): string[] {
  return KEPT_AUDIO_EXTENSIONS.map((ext) => `theme-${key}.${ext}`)
}

/** 内置音乐位的标识（存进 settings 的就是它）。 */
export function builtinAudioRef(key: BuiltinAudioKey): string {
  return `builtin:${key}`
}

/** 导入音乐的标识（`custom:<sha256>.<ext>`）。 */
export function customAudioRef(storedFileName: string): string {
  return `custom:${storedFileName}`
}

/** 是内置音乐位键吗。 */
export function isBuiltinAudioKey(value: unknown): value is BuiltinAudioKey {
  return value === 'mygo' || value === 'mujica'
}

/**
 * 三种形态都带 `ref`，调用方不用为 `none` 写特殊情况。
 */
export type AudioRef =
  | { kind: 'none'; ref: string }
  | { kind: 'builtin'; key: BuiltinAudioKey; ref: string }
  | { kind: 'custom'; fileName: string; ref: string }

/** 把标识解析成结构化引用。**认不出就返回 null**（不抛错、不兜底）。 */
export function parseAudioRef(value: unknown): AudioRef | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === NO_AUDIO) return { kind: 'none', ref: NO_AUDIO }
  if (text.startsWith('builtin:')) {
    const key = text.slice('builtin:'.length)
    return isBuiltinAudioKey(key) ? { kind: 'builtin', key, ref: builtinAudioRef(key) } : null
  }
  if (text.startsWith('custom:')) {
    const fileName = text.slice('custom:'.length)
    return /^[0-9a-f]{64}\.(mp3|wav|flac)$/.test(fileName) ? { kind: 'custom', fileName, ref: customAudioRef(fileName) } : null
  }
  return null
}

/** 播放器偏好（音量 / 静音 / 循环）。都是**要持久化**的东西。 */
export interface AudioPrefs {
  /** 0~1 的音量 */
  volume: number
  /** 是否静音 */
  muted: boolean
  /** 是否循环播放 */
  loop: boolean
}

/** 音量夹到 [0,1]，顺手挡掉 NaN / 非数字（渲染层传什么都不该写进库）。 */
export function clampVolume(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.min(1, Math.max(0, value))
}

/** 默认偏好：音量 0.6（不吵）、不静音、不循环。 */
export const DEFAULT_AUDIO_PREFS: AudioPrefs = { volume: 0.6, muted: false, loop: false }

/** 一个可选音乐槽（主进程算好给渲染层看的东西）。 */
export interface AudioSlot {
  /** 语义化标识 */
  ref: string
  /** 来源 */
  kind: 'builtin' | 'custom'
  /** 界面上显示的名字 */
  label: string
  /** 曲目能否取到。false = 界面必须说明"取不到"，不许当作能放 */
  available: boolean
  /** 取音频的协议地址；available=false 时是 null */
  url: string | null
  /** 容器格式（mp3 / wav / flac）；取不到时为 null */
  format: AudioFormat | null
  /** 文件体积（字节）；取不到时为 null */
  bytes: number | null
  /** 导入时间（ISO）；内置位为 null */
  importedAt: string | null
}

/** 渲染层看到的完整音乐状态。 */
export interface AudioState {
  /** 库里存的选择（原样回报） */
  stored: string | null
  /** 当前实际生效的标识（`none` = 没音乐） */
  effective: string
  /** 可选音乐清单（两套内置位恒在最前，然后是导入的） */
  slots: AudioSlot[]
  /** 播放器偏好（音量/静音/循环） */
  prefs: AudioPrefs
  /** 要不要给主人看一句解释（比如"上次选的那首不在了"）。null = 没什么要说的 */
  notice: string | null
}

/** 写 / 导入 / 删除 / 改偏好的返回回路。 */
export type AudioResult = { ok: true; state: AudioState } | { ok: false; error: string }
