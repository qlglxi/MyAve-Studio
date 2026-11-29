/**
 * 网关层 · 脱敏
 *
 * 红线（README + P2-T10/P2-T11 的 forbidden）：密钥**不许**出现在界面、日志、错误文案里。
 * 这里只做一件事：把已知的密钥串从任何要落日志 / 要回渲染层的文本里抹掉。
 */

/** 短于这个长度的一律不抹（否则会把正常词句涂花，比如 key 只有 "ab"） */
const MIN_SECRET_LENGTH = 4

export const REDACTED = '***'

/** 需要脱敏的请求头（值是密钥本身或其派生形式） */
export const SECRET_HEADER_NAMES = ['authorization', 'x-api-key', 'api-key', 'proxy-authorization'] as const

/**
 * 把文本里出现的所有密钥抹成 `***`。
 * `secrets` 里允许有 null / undefined / 太短的串，会被跳过（不抛错）。
 */
export function redactSecret(text: string, secrets: ReadonlyArray<string | null | undefined>): string {
  let out = String(text)
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) continue
    out = out.split(secret).join(REDACTED)
  }
  return out
}

/**
 * 复制一份请求头用于日志：密钥类请求头的值换成 `***`，其余原样。
 * 返回新对象，**不改原 headers**（原对象还要拿去发请求）。
 */
export function redactHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const safe: Record<string, string> = {}
  if (!headers) return safe
  for (const [name, value] of Object.entries(headers)) {
    const isSecret = (SECRET_HEADER_NAMES as readonly string[]).includes(name.toLowerCase())
    safe[name] = isSecret ? REDACTED : value
  }
  return safe
}

/**
 * 截断长文本用于日志（响应体可能几十 KB，全打出来会把日志刷爆）。
 * 截断是**为了可读**，不是为了安全——安全靠 redactSecret。
 */
export function truncateForLog(text: string, limit = 400): string {
  if (text.length <= limit) return text
  return text.slice(0, limit) + `…(+${text.length - limit} 字)`
}
