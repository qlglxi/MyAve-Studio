/**
 * 自定义主题的跨进程契约与校验（P2-T09）
 *
 * 任务书：**保存自定义配色方案 + 方案列表管理**（存 settings、可命名、可选择、可删除；
 * 内置两套不可删）。
 *
 * 规矩（和背景图 / 音乐一个思路）：
 *   · 渲染层只能说"存这个方案（名字 + 这些颜色）"、"用这个方案的 id"、"删这个 id"；
 *   · **颜色值也要过白名单**：CSS 变量是要塞进 `<html>` 的 style 的，绝不能由渲染层随便塞字符串
 *     （塞个 `url(...)` 或 `var(--x)` 进去就是一次样式注入）。所以这里只放行
 *     `#rgb/#rgba/#rrggbb/#rrggbbaa` 与 `rgb()/rgba()/hsl()/hsla()` 这种"纯颜色字面量"。
 *   · 只允许覆盖**颜色类**令牌：字号 / 间距 / 圆角 / 字体族不归自定义配色管
 *     （那些属于排版与字体决定，改了会破坏整页可读性，也不是"配色方案"该碰的东西）。
 *
 * 本文件是纯逻辑（不 import electron、不碰 SQL），两边共用同一套校验，`npm test` 里能直接钉住。
 */

/**
 * 允许被自定义方案覆盖的令牌（**只有颜色**）。
 * 与 `theme/tokens.css` 里那批颜色令牌一一对应；加新颜色令牌时记得同时加进这里。
 */
export const CUSTOM_THEME_TOKENS = [
  '--myave-primary',
  '--myave-accent',
  '--myave-info',
  '--myave-pink',
  '--myave-sky',
  '--myave-haze',
  '--myave-gold',
  '--myave-bg',
  '--myave-surface',
  '--myave-surface-2',
  '--myave-text',
  '--myave-text-soft',
  '--myave-line',
  '--myave-primary-fg',
  '--myave-success',
  '--myave-warning',
  '--myave-danger'
] as const

export type CustomThemeToken = (typeof CUSTOM_THEME_TOKENS)[number]

/** 方案名长度上限（界面上是一行输入框）。 */
export const MAX_CUSTOM_THEME_NAME = 24
/** 最多存几套方案（防止有人点着玩把库塞满）。 */
export const MAX_CUSTOM_THEMES = 24
/** 一套方案至少要改一个颜色，否则它跟"没改"没区别。 */
export const MIN_CUSTOM_THEME_TOKENS = 1

/** 一套自定义配色方案。 */
export interface CustomTheme {
  /** 稳定 id（由主进程生成，形如 `t-3f9a1c2b`）；渲染层只拿它来选/删 */
  id: string
  /** 主人起的名字 */
  name: string
  /** 只包含被改过的令牌（没改的令牌继续用当前内置主题的值） */
  tokens: Partial<Record<CustomThemeToken, string>>
  /** 最后一次保存时间（ISO 字符串；界面上可以按它排序） */
  updatedAt: string
}

/** 渲染层看到的完整状态。 */
export interface CustomThemeState {
  /** 已保存的方案（最新的在前） */
  list: CustomTheme[]
  /** 当前**生效**的方案 id；null = 没在用自定义方案（用的是内置主题） */
  activeId: string | null
  /** 要不要给主人看一句解释（比如"上次那套方案读不出来，已忽略"）。null = 没什么要说的 */
  notice: string | null
}

export type CustomThemeResult = { ok: true; state: CustomThemeState } | { ok: false; error: string }

/** 十六进制颜色：#rgb / #rgba / #rrggbb / #rrggbbaa。 */
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
/** 函数式颜色：只放行数字 / 小数点 / 百分号 / 逗号 / 空格 / 斜杠（hsl 的新语法用斜杠分隔透明度）。 */
const FUNC = /^(?:rgb|rgba|hsl|hsla)\(\s*[0-9.,%/\s]+\)$/i

/**
 * 校验一个颜色值。只认"纯颜色字面量"，别的（命名色、var()、url()、渐变、表达式）一律 null。
 * 为什么不收命名色（red / white）：白名单越窄越好，而界面上的取色器给出来的就是 #rrggbb。
 */
export function sanitizeColor(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text.length === 0 || text.length > 64) return null
  if (HEX.test(text)) return text.toLowerCase()
  if (FUNC.test(text)) return text.replace(/\s+/g, ' ')
  return null
}

/**
 * 校验一遍令牌表：坏键与坏值**逐个丢掉**（不整块拒绝），返回只含合法项的新对象。
 * 一个合法项都没有时返回 null —— 调用方据此报"这套方案没改任何颜色"。
 */
export function sanitizeTokens(input: unknown): Partial<Record<CustomThemeToken, string>> | null {
  if (!input || typeof input !== 'object') return null
  const source = input as Record<string, unknown>
  const out: Partial<Record<CustomThemeToken, string>> = {}
  for (const token of CUSTOM_THEME_TOKENS) {
    if (!Object.prototype.hasOwnProperty.call(source, token)) continue
    const color = sanitizeColor(source[token])
    if (color !== null) out[token] = color
  }
  return Object.keys(out).length >= MIN_CUSTOM_THEME_TOKENS ? out : null
}

/** 方案名：去首尾空白、去掉控制字符、限长；空的或全是控制字符就 null。 */
export function sanitizeName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (cleaned.length === 0) return null
  return cleaned.slice(0, MAX_CUSTOM_THEME_NAME)
}

/** id 长得像不像我们自己发的（`t-` + 8 位十六进制）。 */
export function isCustomThemeId(value: unknown): value is string {
  return typeof value === 'string' && /^t-[0-9a-f]{8}$/.test(value)
}

/**
 * 生成一个不重复的 id。
 * 用**随机**而不是"按名字派生"：名字可以重名，id 不行（删/选都靠它）。
 * 传入一个随机数函数便于自检（默认 Math.random）。
 */
export function makeCustomThemeId(taken: readonly string[], random: () => number = Math.random): string {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const value = Math.floor(random() * 0xffffffff)
      .toString(16)
      .padStart(8, '0')
      .slice(0, 8)
    const id = `t-${value}`
    if (!taken.includes(id)) return id
  }
  // 极小概率：随机撞了 50 次。用时间戳兜底，保证一定返回一个没被占用的 id。
  const fallback = `t-${Date.now().toString(16).slice(-8).padStart(8, '0')}`
  return taken.includes(fallback) ? `t-${'f'.repeat(8)}` : fallback
}

/**
 * 把库里那段 JSON 解析成方案数组。**容错读取**：
 * 整段不是数组 → 空数组；单条坏了 → 丢掉那一条（返回的 notice 由调用方按"丢了几条"决定）。
 * 这样"手改坏了库"不会让主题页打不开。
 */
export function parseCustomThemes(raw: unknown): { list: CustomTheme[]; dropped: number } {
  if (typeof raw !== 'string' || raw.trim() === '') return { list: [], dropped: 0 }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { list: [], dropped: 1 }
  }
  if (!Array.isArray(parsed)) return { list: [], dropped: 1 }

  const list: CustomTheme[] = []
  const taken: string[] = []
  let dropped = 0
  for (const entry of parsed) {
    const item = entry as Partial<CustomTheme> | null
    const id = item && isCustomThemeId(item.id) ? item.id : null
    const name = item ? sanitizeName(item.name) : null
    const tokens = item ? sanitizeTokens(item.tokens) : null
    if (!id || !name || !tokens || taken.includes(id)) {
      dropped += 1
      continue
    }
    taken.push(id)
    list.push({
      id,
      name,
      tokens,
      updatedAt: typeof item?.updatedAt === 'string' && item.updatedAt.length <= 40 ? item.updatedAt : new Date(0).toISOString()
    })
  }
  // 最新的在前（同一毫秒时按 id 稳定排序，避免列表顺序抖动）
  list.sort((a, b) => (a.updatedAt === b.updatedAt ? a.id.localeCompare(b.id) : a.updatedAt < b.updatedAt ? 1 : -1))
  return { list: list.slice(0, MAX_CUSTOM_THEMES), dropped }
}

/** 一套方案 → 要写进 `<html>` style 的 CSS 变量表。 */
export function toCssVariables(theme: CustomTheme): Record<string, string> {
  const out: Record<string, string> = {}
  for (const token of CUSTOM_THEME_TOKENS) {
    const color = theme.tokens[token]
    if (color !== undefined) out[token] = color
  }
  return out
}
