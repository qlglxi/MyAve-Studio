/**
 * 自定义主题 · settings 表读写（P2-T09）
 *
 * 两个固定键，调用方给不了键：
 *   · `theme.custom.list`   —— 已保存的方案（JSON 数组，读的时候按白名单逐条校验）
 *   · `theme.custom.active` —— 当前生效的方案 id（`none` = 没在用自定义方案）
 *
 * 为什么方案们塞在一个键里而不是"一套方案一行"：
 *   settings 表的语义是"固定几个语义化键"（见 data/settings.ts 的前缀白名单），
 *   动态键名会把"渲染层说不出键名"这条边界打破。方案是**数据**，就该按数据整段存取；
 *   校验责任在 shared/custom-theme.ts 里（读坏条目丢掉、写的时候逐项过白名单）。
 *
 * 内置两套（mygo / mujica）**不在这个列表里**，所以"内置不可删"是天然成立的：
 * 列表里只可能有自定义方案，删除接口也只认 `t-xxxxxxxx` 这种 id。
 */
import type { Database } from 'better-sqlite3'
import {
  MAX_CUSTOM_THEMES,
  isCustomThemeId,
  makeCustomThemeId,
  parseCustomThemes,
  sanitizeName,
  sanitizeTokens,
  type CustomTheme,
  type CustomThemeState
} from '../../shared/custom-theme'

export const CUSTOM_THEME_LIST_KEY = 'theme.custom.list'
export const CUSTOM_THEME_ACTIVE_KEY = 'theme.custom.active'
/** 没有在用自定义方案时的哨兵值（和 NO_BACKGROUND / NO_AUDIO 一个套路）。 */
export const NO_CUSTOM_THEME = 'none'

function getSetting(db: Database, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: unknown } | undefined
  if (!row || row.value === null || row.value === undefined) return null
  return String(row.value)
}

function putSetting(db: Database, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(key, value)
}

function deleteSetting(db: Database, key: string): void {
  db.prepare('DELETE FROM settings WHERE key = ?').run(key)
}

/** 读整段状态（列表 + 当前生效 id）。坏条目丢掉并计数，交给上层决定要不要提示主人。 */
export function readCustomThemes(db: Database): CustomThemeState {
  const parsed = parseCustomThemes(getSetting(db, CUSTOM_THEME_LIST_KEY))
  const activeRaw = getSetting(db, CUSTOM_THEME_ACTIVE_KEY)
  const active = isCustomThemeId(activeRaw) && parsed.list.some((item) => item.id === activeRaw) ? activeRaw : null

  let notice: string | null = null
  if (parsed.dropped > 0) {
    notice = `有 ${parsed.dropped} 条自定义主题读不出来（已忽略，不影响其它功能）。`
  } else if (activeRaw !== null && activeRaw !== NO_CUSTOM_THEME && active === null) {
    // 库里指着一个已经不存在的方案（例如手工删过列）——说清楚，别让界面显示得像是生效了
    notice = '上次用的自定义主题找不到了，已改用内置主题。'
  }
  return { list: parsed.list, activeId: active, notice }
}

/**
 * 存一套方案。传 id 就是覆盖那一套（改名/改色），不传就是新建。
 * 返回新状态；校验不过直接抛错（不写库、不返回假成功）。
 */
export function saveCustomTheme(
  db: Database,
  input: { id?: unknown; name: unknown; tokens: unknown }
): CustomThemeState {
  const name = sanitizeName(input.name)
  if (name === null) throw new Error('方案名不能为空（最多 24 个字）')
  const tokens = sanitizeTokens(input.tokens)
  if (tokens === null) throw new Error('这套方案一个有效颜色都没有（至少要改一个颜色，且必须是合法色值）')

  const current = readCustomThemes(db)
  const updating = isCustomThemeId(input.id) ? input.id : null
  const existing = updating ? current.list.find((item) => item.id === updating) : undefined
  if (updating && !existing) throw new Error('要覆盖的那套方案不在了（可能刚被删过），请重新保存为新方案')
  if (!updating && current.list.length >= MAX_CUSTOM_THEMES) {
    throw new Error(`最多存 ${MAX_CUSTOM_THEMES} 套自定义主题，先删一套再存`)
  }

  const theme: CustomTheme = {
    id: existing ? existing.id : makeCustomThemeId(current.list.map((item) => item.id)),
    name,
    tokens,
    updatedAt: new Date().toISOString()
  }
  const next = [theme, ...current.list.filter((item) => item.id !== theme.id)]
  writeList(db, next)
  // 存完就选中它：主人的动作是"我调好了，用起来"，不该还要再点一次
  putSetting(db, CUSTOM_THEME_ACTIVE_KEY, theme.id)
  return readCustomThemes(db)
}

/** 删一套方案。删掉的正好是正在用的那套时，选择跟着落地（不留指向空气的库值）。 */
export function deleteCustomTheme(db: Database, id: unknown): CustomThemeState {
  if (!isCustomThemeId(id)) throw new Error('要删的是哪一套？只认自定义方案的 id（内置主题删不了）')
  const current = readCustomThemes(db)
  if (!current.list.some((item) => item.id === id)) throw new Error('这套方案已经不在了（可能刚被删过）')

  writeList(db, current.list.filter((item) => item.id !== id))
  if (current.activeId === id) putSetting(db, CUSTOM_THEME_ACTIVE_KEY, NO_CUSTOM_THEME)
  return readCustomThemes(db)
}

/** 选用 / 停用自定义方案。`null` 或 `none` = 回到内置主题的两套令牌。 */
export function setActiveCustomTheme(db: Database, id: unknown): CustomThemeState {
  if (id === null || id === undefined || id === NO_CUSTOM_THEME) {
    putSetting(db, CUSTOM_THEME_ACTIVE_KEY, NO_CUSTOM_THEME)
    return readCustomThemes(db)
  }
  if (!isCustomThemeId(id)) throw new Error('要用的方案 id 不认识（内置主题不在这个列表里）')
  const current = readCustomThemes(db)
  if (!current.list.some((item) => item.id === id)) throw new Error('这套方案不在了，换一套再试')
  putSetting(db, CUSTOM_THEME_ACTIVE_KEY, id)
  return readCustomThemes(db)
}

function writeList(db: Database, list: CustomTheme[]): void {
  if (list.length === 0) {
    // 空列表直接删键：库干净，读的时候自然就是空数组
    deleteSetting(db, CUSTOM_THEME_LIST_KEY)
    return
  }
  putSetting(db, CUSTOM_THEME_LIST_KEY, JSON.stringify(list.slice(0, MAX_CUSTOM_THEMES)))
}
