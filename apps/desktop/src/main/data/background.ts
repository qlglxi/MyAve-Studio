/**
 * 背景图选择 · settings 表读写（P2-T06 step 3）
 *
 * 和主题（data/theme.ts）一个规矩，且**故意不复用** data/settings.ts 的通用 KV：
 *   1. 键名钉死成常量 `background.current`，调用方给不了键；
 *   2. 值必须在写之前过 `parseBackgroundRef` 白名单（`none` / `builtin:mygo|mujica` / `custom:<sha256>.<ext>`），
 *      非法值**直接抛错**，不静默纠正 —— 免得库里悄悄攒下一堆"看起来存上了"的脏值；
 *   3. 读的时候**原样返回库里那串文本**（不美化）。"这串值还找不找得到对应的图"是文件层的事，
 *      由 backgrounds/runtime.ts 判断并把结论（notice）如实报给界面。
 *      库和文件系统是两份状态，读的时候混在一起判会掩盖"图被删了"这类真实情况。
 */
import type { Database } from 'better-sqlite3'
import { parseBackgroundRef, type BackgroundRef } from '../../shared/backgrounds'

// Fixed semantic setting; callers cannot supply keys, SQL or paths.
export const BACKGROUND_SETTING_KEY = 'background.current'

/** 读库里存的选择。没存过 / 值为 NULL 时返回 null（**不抛错**：首次启动本来就没有）。 */
export function readBackgroundSetting(db: Database): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(BACKGROUND_SETTING_KEY) as
    | { value: unknown }
    | undefined
  if (!row || row.value === null || row.value === undefined) return null
  return String(row.value)
}

/**
 * 写选择。值必须能被解析成合法引用，否则抛错（**不写库、不返回假成功**）。
 * 返回解析后的结构化引用，调用方不用再解一次。
 */
export function writeBackgroundSetting(db: Database, ref: unknown): BackgroundRef {
  const parsed = parseBackgroundRef(ref)
  if (!parsed) {
    throw new Error('背景图标识不认识（只能是 none / builtin:mygo / builtin:mujica / custom:<文件名>）')
  }
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(BACKGROUND_SETTING_KEY, parsed.ref)
  return parsed
}
