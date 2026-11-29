/**
 * 数据层 · settings 表读写（DP-01）
 *
 * settings 是**键值表**（`key` PK / `value` 文本 / `updated_at`），schema 由 db/schema.sql 定，
 * 本任务**不动表结构**，只读写键值。
 *
 * 三条硬规矩（DP-01 红线）：
 *  1. **语义化**：对外只有 `readSetting(key)` / `writeSetting(key, value)`，
 *     没有 `runSql` / `exec` 这类能把 SQL 字符串带进来的入口。
 *  2. **键名前缀白名单**：只放行 `ALLOWED_SETTING_PREFIXES` 里登记过的前缀（桌宠偏好、角色卡多余字段、
 *     世界书、用户设定、表情包），越界**直接抛错**。
 *     这只是"防止有人把它当通用 KV 用"的第一道闸；将来别的模块要写自己的键，
 *     得在这里显式加一条前缀（那时候再决定要不要分组），不许悄悄放宽。
 *  3. **不进渲染层**：本文件只在主进程内被 `src/main/pet/` 用；
 *     `src/preload/index.ts` 里**没有**任何指向这两个函数的方法（白名单仍是原来那 4 条）。
 */
import type { Database as DatabaseType } from 'better-sqlite3'

/** 允许本层读写的键前缀白名单（DP-01：桌宠位置/大小）。 */
// 目前放行四类：
//   pet.*              —— DP-01 桌宠窗口位置/大小
//   character.extra.*  —— P4-T06 导入角色卡时"多余的未知字段"（不静默丢弃，原样存这儿，导出时再拼回去）
//   worldbook.*        —— P4-T08 世界书整本（JSON 文本）
//   userprofile.*      —— P4-T08 用户设定框架（"对面这个人是谁 + 什么关系"）
//   sticker.*          —— P4-T08 表情包（按角色 slug 分包，JSON 文本）
//   seed.*             —— 种子版本戳（P4-T10 换了一批角色卡人设，靠它判断要不要把新的人设推给老库）
export const ALLOWED_SETTING_PREFIXES = [
  'pet.',
  'character.extra.',
  'worldbook.',
  'userprofile.',
  'sticker.',
  'seed.'
] as const

/** 校验键名：必须是字符串、非空、命中白名单前缀。越界一律抛错，不静默失败。 */
export function assertSettingKeyAllowed(key: string): string {
  if (typeof key !== 'string' || key.trim() === '') {
    throw new Error('settings 键名非法：必须是非空字符串')
  }
  const trimmed = key.trim()
  const hit = ALLOWED_SETTING_PREFIXES.some((prefix) => trimmed.startsWith(prefix))
  if (!hit) {
    throw new Error(
      `settings 键名越界：${JSON.stringify(trimmed)}；` +
        `本层只放行前缀 ${ALLOWED_SETTING_PREFIXES.join(' / ')} 的键（要加前缀请改 data/settings.ts 的白名单）`
    )
  }
  return trimmed
}

/**
 * 读一个配置项。键不存在 / value 是 NULL 时返回 null（**不抛错** ——
 * 第一次启动时桌宠位置本来就不存在，那是正常情况，不是错误）。
 */
export function readSetting(db: DatabaseType, key: string): string | null {
  const safeKey = assertSettingKeyAllowed(key)
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(safeKey) as
    | { value: string | null }
    | undefined
  if (!row || row.value === null || row.value === undefined) return null
  return String(row.value)
}

/** 写一个配置项（存在则覆盖并刷新 updated_at）。返回写入后的键名。 */
export function writeSetting(db: DatabaseType, key: string, value: string): string {
  const safeKey = assertSettingKeyAllowed(key)
  if (typeof value !== 'string') {
    throw new Error(`settings 值必须是字符串：${safeKey} 收到了 ${typeof value}`)
  }
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(safeKey, value)
  return safeKey
}

/** 删一个配置项（存在才删；返回是否真删掉了）。键名同样过白名单。 */
export function deleteSetting(db: DatabaseType, key: string): boolean {
  const safeKey = assertSettingKeyAllowed(key)
  const result = db.prepare('DELETE FROM settings WHERE key = ?').run(safeKey)
  return result.changes > 0
}
