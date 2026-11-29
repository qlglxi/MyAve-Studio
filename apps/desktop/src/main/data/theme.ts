/**
 * 主题读写（P2-T05）。
 *
 * 为什么不让它走 data/settings.ts 的通用 KV：
 * 那两个函数的键名过前缀白名单（`pet.`），而主题要的是**固定一个键 + 值也要白名单**。
 * 这里直接把键钉死成常量、值钉死成 mygo / mujica，
 * 渲染层递什么都改不了"写哪个键"这件事（值非法直接抛错，不静默纠正）。
 */
import type { Database } from 'better-sqlite3'
import { assertThemeName, DEFAULT_THEME, isThemeName, type ThemeName } from '../../shared/theme'

// Fixed semantic setting; callers cannot supply keys, SQL or paths.
export const THEME_SETTING_KEY = 'theme.current'
export function readTheme(db: Database): ThemeName {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(THEME_SETTING_KEY) as
    | { value: unknown }
    | undefined
  if (!row) return DEFAULT_THEME
  if (!isThemeName(row.value)) throw new Error('已保存的主题无效，请重新选择主题')
  return row.value
}
export function writeTheme(db: Database, theme: unknown): ThemeName {
  assertThemeName(theme)
  db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`).run(
    THEME_SETTING_KEY,
    theme
  )
  return theme
}

// ---------------------------------------------------------------------------
// 三合一联动开关（P2-T08）
// ---------------------------------------------------------------------------

/** 可以被"联动"的两项。配色永远跟着主题（它就是主题本身），所以只有背景图与音乐有开关。 */
export const LINKABLE_ITEMS = ['background', 'audio'] as const
export type LinkableItem = (typeof LINKABLE_ITEMS)[number]

/** 键名同样是固定的，调用方给不了键。 */
export const THEME_LINK_KEYS: Record<LinkableItem, string> = {
  background: 'link.background',
  audio: 'link.audio'
}

export function isLinkableItem(value: unknown): value is LinkableItem {
  return value === 'background' || value === 'audio'
}

/**
 * 读某一项是否**跟随主题**。没存过 = 跟随（默认联动，PRD F1-5 的"默认联动"）。
 * 值只认 '1'/'0'；别的脏值按默认处理（跟随），并把判断权交给运行时 —— 这里不抛错，
 * 因为"启动时读到一个坏值"不该让主题页起不来。
 */
export function readThemeLink(db: Database, item: LinkableItem): boolean {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(THEME_LINK_KEYS[item]) as
    | { value: unknown }
    | undefined
  if (!row) return true
  if (row.value === '0') return false
  if (row.value === '1') return true
  return true
}

/** 写某一项的联动开关。非布尔直接抛错（渲染层传错就是 bug，不替它兜）。 */
export function writeThemeLink(db: Database, item: unknown, linked: unknown): LinkableItem {
  if (!isLinkableItem(item)) throw new Error('要改的是哪一项？只认 background / audio')
  if (typeof linked !== 'boolean') throw new Error('联动开关只能是 true / false')
  db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`).run(
    THEME_LINK_KEYS[item],
    linked ? '1' : '0'
  )
  return item
}

/** 一次读回两项（界面要显示两个开关）。 */
export function readThemeLinkage(db: Database): Record<LinkableItem, boolean> {
  return {
    background: readThemeLink(db, 'background'),
    audio: readThemeLink(db, 'audio')
  }
}
