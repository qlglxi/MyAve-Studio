/**
 * 帧图目录选择 · settings 读写（P3-T03）
 *
 * 和背景图（data/background.ts）一个规矩，**不复用** data/settings.ts 的通用 KV：
 *   1. 键名钉死成常量 `lines.shotsDir`，调用方给不了别的键；
 *   2. 值是**目录**（由主进程的目录选择框给出），写之前只做最少校验：
 *      非空、不含 NUL、长度合理、不是相对路径 —— 合法与否最终以"能不能找到帧图"为准，
 *      状态由 shots 服务如实报，不在这里假装成功；
 *   3. 读的时候原样返回，不美化（盘符变了找不到目录，那是运行时该报的事）。
 */
import { isAbsolute } from 'node:path'
import type { Database } from 'better-sqlite3'

/** 固定键：帧图根目录（一般选 mygo 的 out 目录，里面有 shots 子目录） */
export const SHOTS_SETTING_KEY = 'lines.shotsDir'

/** 读选过的目录；没选过返回 null（首次使用本来就没有，不是错误）。 */
export function readShotsSetting(db: Database): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SHOTS_SETTING_KEY) as
    | { value: unknown }
    | undefined
  if (!row || row.value === null || row.value === undefined) return null
  const value = String(row.value)
  return value.trim() === '' ? null : value
}

/**
 * 写选过的目录。值必须像一条绝对路径（不是相对路径、不含 NUL），否则抛错。
 * 返回写入的值，调用方不用再读一次。
 */
export function writeShotsSetting(db: Database, directory: unknown): string {
  if (typeof directory !== 'string') throw new Error('帧图目录必须是字符串')
  const value = directory.trim()
  if (value === '' || value.includes('\u0000')) throw new Error('帧图目录不合法（空路径或含非法字符）')
  if (value.length > 4000) throw new Error('帧图目录太长了')
  if (!isAbsolute(value)) throw new Error('帧图目录必须是绝对路径')
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(SHOTS_SETTING_KEY, value)
  return value
}

/** 清掉选择（回到自动发现 / 未配置）。存在才删。 */
export function clearShotsSetting(db: Database): boolean {
  const result = db.prepare('DELETE FROM settings WHERE key = ?').run(SHOTS_SETTING_KEY)
  return result.changes > 0
}