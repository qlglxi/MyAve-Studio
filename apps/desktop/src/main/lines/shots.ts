/**
 * 帧图目录 · 解析与取图（P3-T03）
 *
 * 这一版**不做"现抽帧"**：mygo 工具链已经把每一条台词的中帧抽好落在 `out\shots\<集>\*.jpg`
 * （26 集 / 4136 张，2026-10-27 建成），`lines.shot` 存的就是相对路径。
 * 所以应用侧只做三件事：找到那个目录 → 把相对路径变成只读协议地址 → 取字节。
 * 好处很直接：不用在客户端塞 ffmpeg、不用配每集视频、点一下就是读一张已经存在的 JPEG（毫秒级）。
 * 代价：帧图得跟库一起搬（目录由主人选一次，路径存 settings）。任务书里"按时间轴抽帧"那一步，
 * 在这里落成"按 mid_ms 已经抽好的那几张里取"——见 docs/tasks/phase-3-lines.json 的 notes。
 *
 * 安全（与背景图 / 音乐同一套口径）：
 *   1. 地址形状白名单：只认 `myave-shot://frame/<URL 编码的相对路径>`；
 *   2. 路径白名单：解码后必须仍是**相对路径**，不许绝对路径 / 盘符 / `..` / NUL；
 *   3. 目录白名单：拼出来的绝对路径必须落在**主人选的那一个根目录**里（前缀校验，大小写不敏感）；
 *   4. 扩展名白名单：只服务 jpg / jpeg / png / webp。
 * 任何一条不过 → null，调用方回 404；不把"为什么不行"透给渲染层。
 *
 * 本文件**不 import electron**，所以单元自检能在普通 node 里直接跑。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { SHOT_EXTENSIONS, SHOT_HOST, SHOT_PROTOCOL } from '../../shared/lines-shot'
import type { LineShotState, ShotMissingReason } from '../../shared/lines-shot'
import { contentTypeOfFile } from '../media/store'

/** 数帧图时最多数这么多张就停（4136 张全数一遍在 exFAT 上要一会儿，界面不需要精确值） */
export const FRAME_COUNT_CAP = 2000

/** 目录状态的缓存时间：5 秒内重复问不重新扫盘（选目录 / 换目录时会 invalidate） */
export const STATE_TTL_MS = 5000

/** 扩展名是否在帧图白名单里（大小写不敏感） */
export function hasShotExtension(pathOrName: string): boolean {
  const lower = pathOrName.toLowerCase()
  return SHOT_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

/**
 * 把库里的 `shot` 字段归一化成**安全的相对路径**（POSIX 分隔符）。
 * 不合法就返回 null —— 绝不"修一修接着用"。
 *
 * 合法：`shots\S02E01\S02E01-00021000-000.jpg`（mygo 的真实写法，反斜杠）
 * 非法：绝对路径、`C:\...`、`..\..\db\myave.db`、空串、NUL、非图片扩展名。
 */
export function normalizeShotRelative(shot: unknown): string | null {
  if (typeof shot !== 'string') return null
  const raw = shot.trim()
  if (raw === '' || raw.includes('\u0000')) return null
  if (raw.startsWith('/') || raw.startsWith('\\')) return null
  if (/^[a-zA-Z]:/.test(raw)) return null

  const parts = raw.split(/[\\/]+/).filter((part) => part !== '' && part !== '.')
  if (parts.length === 0) return null
  if (parts.some((part) => part === '..')) return null

  const relative = parts.join('/')
  return hasShotExtension(relative) ? relative : null
}

/** 拼协议地址：`myave-shot://frame/<URL 编码的相对路径>` */
export function buildShotUrl(relative: string): string {
  return `${SHOT_PROTOCOL}://${SHOT_HOST}/${encodeURIComponent(relative)}`
}

/**
 * 解析协议地址 → 相对路径。形状不对 / 穿越 / 扩展名不对一律 null。
 * 先解码再校验：`..%2F..%2Fdb%2Fmyave.db` 解码后会被 normalizeShotRelative 的 `..` 规则挡下。
 */
export function parseShotUrl(requestUrl: string): string | null {
  if (typeof requestUrl !== 'string') return null
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)(\/[^?#]*)?/.exec(requestUrl.trim())
  if (!match) return null
  if (match[1].toLowerCase() !== SHOT_PROTOCOL) return null
  if (match[2] !== SHOT_HOST) return null
  const pathname = match[3] ?? ''
  if (!pathname.startsWith('/')) return null

  let decoded: string
  try {
    decoded = decodeURIComponent(pathname.slice(1))
  } catch {
    return null
  }
  return normalizeShotRelative(decoded)
}

/** 目标是不是在 base 目录之内（大小写不敏感：Windows 路径不区分大小写） */
function isInside(base: string, target: string): boolean {
  const prefix = resolve(base).toLowerCase() + sep
  return resolve(target).toLowerCase().startsWith(prefix)
}

/**
 * 找出"真正装着集数子目录"的那一层。
 * 规则刻意简单，不做启发式猜：
 *   1. `<root>\shots` 是目录 → 用它（主人选的是 mygo 的 out 目录，最常见）；
 *   2. root 自己的名字就叫 `shots` → 用它（主人直接选了帧图目录）；
 *   3. 都不是 → null（界面提示"这个目录里没有 shots 子目录"）。
 */
export function findFrameBase(rootDir: string | null): string | null {
  if (typeof rootDir !== 'string' || rootDir.trim() === '') return null
  const root = resolve(rootDir)
  try {
    if (!statSync(root).isDirectory()) return null
  } catch {
    return null
  }

  const nested = join(root, 'shots')
  try {
    if (statSync(nested).isDirectory()) return nested
  } catch {
    // 没有 shots 子目录，继续看第 2 条
  }
  return basename(root).toLowerCase() === 'shots' ? root : null
}

/**
 * 相对路径 → 绝对文件路径。**这是目录白名单的唯一关卡。**
 * 两种候选都试：原样、以及去掉开头的 `shots/`（库里的值相对 out，而 base 已经是 out\shots）。
 * 两个候选都过前缀校验，所以不存在"去掉前缀就能跑出目录"的口子。
 */
export function resolveShotFile(baseDir: string | null, relative: string): string | null {
  if (!baseDir) return null
  const candidates = [relative]
  if (relative.startsWith('shots/')) candidates.push(relative.slice('shots/'.length))

  for (const candidate of candidates) {
    const full = resolve(join(baseDir, candidate))
    if (!isInside(baseDir, full)) continue
    try {
      if (statSync(full).isFile()) return full
    } catch {
      // 这个候选不存在，试下一个
    }
  }
  return null
}

/** 递归数帧图（数到上限就停），只认同扩展名白名单的文件 */
export function countFrameFiles(baseDir: string, cap: number = FRAME_COUNT_CAP): { count: number; capped: boolean } {
  let count = 0
  const stack: string[] = [baseDir]
  while (stack.length > 0) {
    const current = stack.pop() as string
    let entries: Array<{ name: string; isDirectory: () => boolean; isFile: () => boolean }>
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        stack.push(join(current, entry.name))
        continue
      }
      if (!entry.isFile()) continue
      if (!hasShotExtension(entry.name)) continue
      count += 1
      if (count >= cap) return { count, capped: true }
    }
  }
  return { count, capped: false }
}

export interface ShotService {
  /** 现在能不能看图：目录在不在、里面有没有帧图 */
  state(): LineShotState
  /** 把库里的一条 shot 解析成协议地址；拿不到就给出原因 */
  resolve(shot: string | null): { url: string } | { url: null; reason: ShotMissingReason }
  /** 协议处理器：地址 → 字节（拿不到返回 null，调用方回 404） */
  handle(requestUrl: string): { body: Buffer; contentType: string } | null
  /** 目录变了（换盘 / 换目录）之后清缓存 */
  invalidate(): void
}

export interface ShotServiceOptions {
  /** 当前生效的根目录（由设置 / 环境变量 / 开发期自动发现决定；null = 没配） */
  rootDir: () => string | null
  /** 时钟（自检注入用） */
  now?: () => number
  /** 数帧图的上限（自检用小值） */
  countCap?: number
}

/**
 * 建一个取图服务。**纯依赖注入**：rootDir 是函数，所以主人换了目录立刻生效；
 * 目录状态与帧数缓存 5 秒，避免每次翻页都去扫 4136 个文件。
 */
export function createShotService(options: ShotServiceOptions): ShotService {
  const now = options.now ?? (() => Date.now())
  const cap = options.countCap ?? FRAME_COUNT_CAP
  let cachedState: { at: number; value: LineShotState } | null = null
  let cachedBase: { root: string | null; base: string | null } | null = null

  function frameBase(): string | null {
    const root = options.rootDir()
    if (cachedBase && cachedBase.root === root) return cachedBase.base
    const base = findFrameBase(root)
    cachedBase = { root, base }
    return base
  }

  function buildState(): LineShotState {
    const root = options.rootDir()
    if (!root) {
      return {
        configured: false,
        rootDir: null,
        rootExists: false,
        framesReady: false,
        frameCount: 0,
        frameCountCapped: false,
        notice: '还没选帧图目录。点下面的「选帧图目录」，选中 mygo 的 out 目录（里面有 shots 子目录）就能看图了。'
      }
    }
    let rootExists = false
    try {
      rootExists = statSync(resolve(root)).isDirectory()
    } catch {
      rootExists = false
    }
    if (!rootExists) {
      return {
        configured: true,
        rootDir: root,
        rootExists: false,
        framesReady: false,
        frameCount: 0,
        frameCountCapped: false,
        notice: `帧图目录现在找不到：${root}。盘符变了还是目录被挪了？重新选一次。`
      }
    }
    const base = frameBase()
    if (!base) {
      return {
        configured: true,
        rootDir: root,
        rootExists: true,
        framesReady: false,
        frameCount: 0,
        frameCountCapped: false,
        notice: `这个目录里没有 shots 子目录，也没有帧图：${root}。选 mygo 的 out 目录，或者直接选 shots 目录。`
      }
    }
    const counted = countFrameFiles(base, cap)
    return {
      configured: true,
      rootDir: root,
      rootExists: true,
      framesReady: counted.count > 0,
      frameCount: counted.count,
      frameCountCapped: counted.capped,
      notice:
        counted.count > 0
          ? `帧图目录：${base}（${counted.capped ? '至少 ' : ''}${counted.count} 张）`
          : `帧图目录是空的：${base}。可能是还没抽帧，或者选错了目录。`
    }
  }

  return {
    state(): LineShotState {
      const at = now()
      if (cachedState && at - cachedState.at < STATE_TTL_MS) return cachedState.value
      const value = buildState()
      cachedState = { at, value }
      return value
    },

    resolve(shot: string | null): { url: string } | { url: null; reason: ShotMissingReason } {
      const base = frameBase()
      if (!base) return { url: null, reason: 'not-configured' }
      if (shot === null || String(shot).trim() === '') return { url: null, reason: 'no-shot-field' }
      const relative = normalizeShotRelative(shot)
      if (!relative) return { url: null, reason: 'bad-path' }
      const file = resolveShotFile(base, relative)
      if (!file) return { url: null, reason: 'file-missing' }
      return { url: buildShotUrl(relative) }
    },

    handle(requestUrl: string): { body: Buffer; contentType: string } | null {
      const relative = parseShotUrl(requestUrl)
      if (!relative) return null
      const base = frameBase()
      const file = resolveShotFile(base, relative)
      if (!file) return null
      try {
        return { body: readFileSync(file), contentType: contentTypeOfFile(file) }
      } catch {
        return null
      }
    },

    invalidate(): void {
      cachedState = null
      cachedBase = null
    }
  }
}