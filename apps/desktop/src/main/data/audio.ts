/**
 * 背景音乐 · settings 表读写（P2-T07）
 *
 * 和主题 / 背景图一个规矩，且同样**不复用**通用 KV：
 *   键名钉死成常量，调用方给不了键；值在写之前过白名单，非法值直接抛错（不静默纠正）。
 *
 * 存四行：`audio.current`（选中的曲子）、`audio.volume`、`audio.muted`、`audio.loop`。
 * 为什么要存音量/静音/循环：PRD（prd_extracted.txt:77）写着"重启应用后主题与音乐状态保持"，
 * 主人调好的音量不该每次重开都回到默认。
 *
 * 读的时候一律**容错**（库里可能是旧版本写的脏值 / NULL）：
 *   读不出合法值就返回默认值，并把"当前弦"的真相留给运行时去如实回报 ——
 *   这里不抛错，是因为"启动时读一个坏值"不该让整个音乐模块起不来。
 */
import type { Database } from 'better-sqlite3'
import {
  clampVolume,
  DEFAULT_AUDIO_PREFS,
  parseAudioRef,
  type AudioPrefs,
  type AudioRef
} from '../../shared/audio'

export const AUDIO_SETTING_KEY = 'audio.current'
export const AUDIO_VOLUME_KEY = 'audio.volume'
export const AUDIO_MUTED_KEY = 'audio.muted'
export const AUDIO_LOOP_KEY = 'audio.loop'

/** 一条 upsert（键固定，只写值）。 */
function putSetting(db: Database, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(key, value)
}

function getSetting(db: Database, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: unknown } | undefined
  if (!row || row.value === null || row.value === undefined) return null
  return String(row.value)
}

/** 读库里存的曲子。没存过 / 值为 NULL 时返回 null（首次启动本来就没有）。 */
export function readAudioSetting(db: Database): string | null {
  return getSetting(db, AUDIO_SETTING_KEY)
}

/** 写曲子。值必须能被解析成合法引用，否则抛错（不写库、不返回假成功）。 */
export function writeAudioSetting(db: Database, ref: unknown): AudioRef {
  const parsed = parseAudioRef(ref)
  if (!parsed) {
    throw new Error('音乐标识不认识（只能是 none / builtin:mygo / builtin:mujica / custom:<文件名>）')
  }
  putSetting(db, AUDIO_SETTING_KEY, parsed.ref)
  return parsed
}

/**
 * 读播放器偏好。任何一项不合法就那一项回默认值（不是整块回默认），
 * 因为"音量是脏值"不该把"上次设的循环"也一起丢掉。
 */
export function readAudioPrefs(db: Database): AudioPrefs {
  // 【2026-10-13 修】不能写成 `Number(getSetting(...))`：没有那一行时它返回 null，
  // 而 Number(null) === 0 —— 于是"第一次启动"的音量会变成 0（等于静音），而不是默认的 0.6。
  // 这个 bug 是被 audio/__tests__/runtime.test.ts 的第一条断言逮出来的。
  const rawVolume = getSetting(db, AUDIO_VOLUME_KEY)
  const volume = rawVolume === null ? null : clampVolume(Number(rawVolume))
  return {
    volume: volume === null ? DEFAULT_AUDIO_PREFS.volume : volume,
    muted: readFlag(db, AUDIO_MUTED_KEY, DEFAULT_AUDIO_PREFS.muted),
    loop: readFlag(db, AUDIO_LOOP_KEY, DEFAULT_AUDIO_PREFS.loop)
  }
}

function readFlag(db: Database, key: string, fallback: boolean): boolean {
  const raw = getSetting(db, key)
  if (raw === '1') return true
  if (raw === '0') return false
  return fallback
}

/** 写音量。只接受有限数字，夹到 [0,1]；别的类型抛错（渲染层传错就是 bug，不替它兜）。 */
export function writeAudioVolume(db: Database, value: unknown): number {
  const volume = clampVolume(value)
  if (volume === null) throw new Error('音量必须是 0~1 的数字')
  putSetting(db, AUDIO_VOLUME_KEY, String(volume))
  return volume
}

/** 写静音 / 循环开关。非布尔抛错。 */
export function writeAudioFlag(db: Database, flag: 'muted' | 'loop', value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error((flag === 'muted' ? '静音' : '循环') + '开关只能是 true / false')
  putSetting(db, flag === 'muted' ? AUDIO_MUTED_KEY : AUDIO_LOOP_KEY, value ? '1' : '0')
  return value
}
