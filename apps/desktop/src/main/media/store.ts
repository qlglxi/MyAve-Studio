/**
 * 媒体文件仓库 · 公共零件（背景图 P2-T06 与背景音乐 P2-T07 共用）
 *
 * 背景图与音乐在本项目里是**同一类东西**：用户从本地选一个文件 → 主进程按内容校验 →
 * 按内容哈希落进 `<userData>/<子目录>` → 渲染层只能拿"语义化标识 + 自定义协议地址"。
 * 差别只在允许的格式、目录名与协议 scheme。
 *
 * 为什么把这几件抽出来共用（而不是各写一份）：
 *   这里每一件都是**安全关卡**（路径穿越白名单、内容寻址命名、协议地址形状）。
 *   抄一份出来，两份就会各自漂移，最后总有一份被绕过。所以规则只留一处。
 *
 * 本文件**不 import electron**（纯 node），所以 `npm test` 里能直接钉住它。
 */
import { createHash } from 'node:crypto'
import { basename, join, resolve, sep } from 'node:path'

/** 内容哈希（sha256 十六进制）。用作文件名 = 来源可追溯、重复导入不堆垃圾。 */
export function contentHash(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * 落盘文件名 = `<sha256>.<ext>`。
 * 刻意**不用主人的原文件名**：原文件名可能带路径、带奇怪字符、还可能与别人重名。
 * 内容哈希天生满足"永不覆盖用户已有文件"（同名 = 同内容，写了也等于没写）。
 */
export function storedFileName(bytes: Buffer, extension: string): string {
  return `${contentHash(bytes)}.${extension}`
}

/**
 * 文件名是不是"导入进来的那一类"（64 位十六进制 + 允许的扩展名之一）。
 * 内置资源（`bg-mygo.png`、`theme-mygo.wav`）不算 —— 它们不能被当作用户文件删掉。
 */
export function isStoredMediaFile(name: string, extensions: readonly string[]): boolean {
  const ext = extensions.join('|')
  return new RegExp(`^[0-9a-f]{64}\\.(${ext})$`).test(name)
}

/**
 * 把一个文件名解析成**目录内**的绝对路径。**这是路径穿越的唯一关卡**：
 * 自定义协议的取文件、导入落盘、删除都从这里过。
 *
 *   1. 先卡形状：只允许"单个路径段"（`basename(name) === name`、不含 `/`、`\`、NUL）；
 *   2. 再过调用方给的**名字白名单**（内置名字 + 内容寻址名字）；
 *   3. 最后做一次 resolve 后的前缀校验（纵深防御）：真拼出目录外的路径，照样返回 null。
 */
export function resolveMediaFile(
  directory: string,
  name: string,
  isAllowedName: (candidate: string) => boolean
): string | null {
  if (typeof name !== 'string' || typeof directory !== 'string' || directory.trim() === '') return null
  if (name !== basename(name)) return null
  if (name.includes('\u0000') || name.includes('/') || name.includes('\\')) return null
  if (!isAllowedName(name)) return null

  const dir = resolve(directory)
  const full = resolve(join(dir, name))
  if (full !== join(dir, name) || !full.startsWith(dir + sep)) return null
  return full
}

/**
 * 解析协议地址，只接受 `<scheme>://<host>/<一个标识>` 这一种形状。
 * 形状不对 / 协议不对 / host 不对 / 多段路径 / 空字节 / 非法百分号编码 / 标识不被白名单认 → null（调用方回 404）。
 *
 * 注意：**裸文件名不算标识**（`bg-mygo.png` 是磁盘上的名字）。协议只认标识，
 * 白名单越窄越好，别给它留"按文件名猜目录"的口子。
 */
export function parseMediaProtocolUrl(
  requestUrl: string,
  options: { scheme: string; host: string; isAllowedRef: (ref: string) => boolean }
): string | null {
  if (typeof requestUrl !== 'string') return null
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)(\/[^?#]*)?/.exec(requestUrl.trim())
  if (!match) return null
  if (match[1] !== options.scheme) return null
  if (match[2] !== options.host) return null
  const pathname = match[3] ?? ''
  if (!pathname.startsWith('/')) return null

  let decoded: string
  try {
    // 先把 %2F 之类解码出来，再判"只剩一个路径段" —— 否则 `..%2F..%2Fdb%2Fmyave.db`
    // 会在解码前看起来像一个干净的段落而蒙混过关。
    decoded = decodeURIComponent(pathname.slice(1))
  } catch {
    return null // 非法百分号编码
  }
  if (decoded === '' || decoded.includes('/') || decoded.includes('\\')) return null
  if (decoded.includes('\u0000')) return null
  return options.isAllowedRef(decoded) ? decoded : null
}

/**
 * 协议请求处理器：给定请求地址，返回响应或 null（null = 主进程回 404）。
 * 形状刻意贴着 electron 的 `protocol.handle`，但本文件不 import electron。
 *
 * `contentType` 由**解析出来的真实文件**决定（不是从地址里猜的）：
 * 内置位的地址里根本没有扩展名（`myave-bg://image/builtin%3Amygo`）——
 * 早先那版按地址尾巴判类型，于是内置图被回成 application/octet-stream（2026-10-13 探针抓到）。
 */
export type MediaRequestHandler = (requestUrl: string) => { body: Buffer; contentType: string } | null

/**
 * 内容类型按**磁盘上那个真实文件**给（不看请求地址长什么样）。
 * Chromium 靠它决定怎么解：给错了会变成"下载"而不是播放/显示。
 * （2026-10-13 就踩过：内置背景图位的地址里没有扩展名，按地址猜全成了 octet-stream。）
 */
export function contentTypeOfFile(file: string): string {
  const lower = file.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.mp3')) return 'audio/mpeg'
  if (lower.endsWith('.wav')) return 'audio/wav'
  if (lower.endsWith('.flac')) return 'audio/flac'
  return 'application/octet-stream'
}
