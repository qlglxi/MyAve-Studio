/**
 * 全局日志脱敏钩子（P2-T11）
 *
 * 任务书要求："全局日志加脱敏钩子：sk- 开头与路径用户名统一替换"。
 * 做法是**记住所有见过的密钥**（只在内存里，进程结束就没了），任何要走日志的字符串都过一遍
 * `safeText()`：把记住的密钥换成 `[已脱敏]`，把路径里的 Windows 用户名换成 `<用户>`。
 *
 * 为什么用"记住见过的密钥"而不是"正则认 sk- 开头"：
 *   · 正则只能认某几家服务商的形状，换成别的 Key（比如 Azure 的 32 位十六进制）就漏了；
 *   · 我们本来就在主进程里**读过**这些密钥（网关要用），顺手记下来是最靠谱的白名单。
 *   正则只作为兜底（`sk-` 开头这种一眼就是密钥的东西，即使还没被读过也先打码）。
 *
 * 红线：本模块只在主进程用。密钥明文**只进不出**：`rememberSecret` 收进去，任何出口都拿不到。
 */
import { redactSecret, REDACTED } from '../gateway/redact'

/** 见过的密钥（只在本进程内存里；删除配置时会一并忘掉） */
const knownSecrets = new Set<string>()

/** 兜底正则：`sk-` 开头的常见密钥形状（还没被 rememberSecret 记住的也先打码） */
const SK_PATTERN = /\bsk-[A-Za-z0-9_-]{6,}\b/g
/** 兜底正则：Windows / macOS / Linux 家目录里的用户名 */
const HOME_PATTERNS: Array<[RegExp, string]> = [
  [/([A-Za-z]:\\Users\\)[^\\/:*?"<>|\r\n]+/gi, `$1<用户>`],
  [/(\\Users\\)[^\\/:*?"<>|\r\n]+/gi, `$1<用户>`],
  [/(\/Users\/)[^/\s"']+/g, `$1<用户>`],
  [/(\/home\/)[^/\s"']+/g, `$1<用户>`]
]

/** 记住一个密钥（网关读到密钥时调用）。太短的忽略 —— 短的会把正常文字误伤成星号。 */
export function rememberSecret(value: string | null | undefined): void {
  if (typeof value !== 'string') return
  const text = value.trim()
  if (text.length < 8) return
  knownSecrets.add(text)
}

/** 忘掉一个密钥（删除配置时调用；也用于自检收尾） */
export function forgetSecret(value: string | null | undefined): void {
  if (typeof value !== 'string') return
  knownSecrets.delete(value.trim())
}

/**
 * 脱敏一段文字：已知密钥 → `[已脱敏]`；`sk-` 开头 → `[已脱敏]`；家目录用户名 → `<用户>`。
 * 任何要写日志/要给界面看的错误文案都该过这一层。
 */
export function safeText(text: unknown): string {
  let out = String(text)
  out = redactSecret(out, [...knownSecrets])
  out = out.replace(SK_PATTERN, REDACTED)
  for (const [pattern, replacement] of HOME_PATTERNS) out = out.replace(pattern, replacement)
  return out
}

/** 一行日志（主进程 stdout 的唯一推荐写法）：先脱敏，再截断，最后加前缀 */
export function logSafe(line: unknown, tag = 'log'): void {
  const text = safeText(line)
  const trimmed = text.length > 800 ? `${text.slice(0, 800)}…(+${text.length - 800} 字)` : text
  process.stdout.write(`[${tag}] ${trimmed}\n`)
}

/** 自检用：现在记住了几个密钥 */
export function secretCount(): number {
  return knownSecrets.size
}

/** 自检用：清空（不要把这条用进产品代码） */
export function resetRedactionForTest(): void {
  knownSecrets.clear()
}
