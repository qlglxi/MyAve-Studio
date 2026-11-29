/**
 * 背景图 · 纯逻辑（P2-T06）
 *
 * 这一层**不 import electron、不碰 SQL、不碰用户数据**，只做四件能独立自检的事：
 *   1. 按**魔术字节**认真格式（png / jpg / webp），顺带解出真实宽高；
 *   2. 算内容哈希 → 得到落盘文件名（内容寻址：同一张图进来一万次也只有一份）；
 *   3. 解析"背景图标识 → 绝对路径"，**路径穿越一律拒绝**（自定义协议与导入都靠它把关）；
 *   4. 校验用到的常数（允许的扩展名、体积上限、单边像素上限）。
 *
 * 为什么按内容认真格式而不是看扩展名：
 *   任务书要求"校验扩展名**和**魔术字节"。只信扩展名的话，把 myave.db 改名成 .png 就能进目录，
 *   之后渲染层拿到一个解码失败的 URL —— 那就是任务书明令禁止的"破图"。
 *
 * 为什么还要解尺寸：
 *   step 1 要求"超长超宽等比缩放不裁切"。渲染层要等比缩放就得先知道原始宽高，
 *   而**尺寸不能交给渲染层自己猜**（猜错就会拉变形）。所以导入时在主进程读准，
 *   连同"按现有令牌算出的展示尺寸"一起给渲染层。
 */
import {
  contentHash as sharedContentHash,
  isStoredMediaFile,
  resolveMediaFile,
  storedFileName
} from '../media/store'

/** 允许导入的扩展名（任务书原文：png / jpg / webp 三种）。 */
export const KEPT_IMAGE_EXTENSIONS = ['png', 'jpg', 'webp'] as const

/** 一个扩展名。 */
export type KeptImageExtension = (typeof KEPT_IMAGE_EXTENSIONS)[number]

/** 认出来的容器格式名。 */
export type ImageFormat = 'png' | 'jpeg' | 'webp'

/** 导入体积上限：20MB。够放 4K 截图，又不至于让一次误点把盘写满。 */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024

/**
 * 单边像素上限 20000。
 * 判这个是为了让"尺寸解出来一定是可信的"：解不出 / 离谱的图宁可拒掉，也不要一张会拉爆显存的图。
 */
export const DEFAULT_IMAGE_MAX_EDGE = 20000

/** 解出来的图片头信息。 */
export interface ImageHeader {
  /** 容器格式 */
  format: ImageFormat
  /** 与格式对应的落盘扩展名（jpeg → jpg） */
  extension: KeptImageExtension
  /** 原始宽度（像素） */
  width: number
  /** 原始高度（像素） */
  height: number
}

// ---------------------------------------------------------------------------
// 一、按魔术字节认格式 + 解尺寸
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * 容器格式（不看扩展名）。
 * 认不出来就返回 null —— **不抛错**：调用方要的正是"这是个布尔判断"，抛错反而逼它写 try。
 */
export function detectImageExtension(bytes: Buffer): KeptImageExtension | null {
  return inspectImageBytes(bytes)?.extension ?? null
}

/**
 * 解出图片头信息（格式 + 宽高）。任何一步对不上就返回 null。
 * 三种格式各解各的头部结构（PNG 的 IHDR 带 CRC32、JPEG 要扫段、WebP 有 3 种子格式），
 * 不用第三方解码库：解头部只需要几十行，而且**不需要 native 依赖**，npm test 里就能跑。
 */
export function inspectImageBytes(bytes: Buffer): ImageHeader | null {
  if (!Buffer.isBuffer(bytes) || bytes.length < 16) return null
  const png = readPng(bytes)
  if (png) return png
  const jpeg = readJpeg(bytes)
  if (jpeg) return jpeg
  return readWebp(bytes)
}

/** 尺寸合法性：正整数且不超过单边上限。**三种格式共用这一道闸**。 */
function accept(format: ImageFormat, extension: KeptImageExtension, width: number, height: number): ImageHeader | null {
  for (const value of [width, height]) {
    if (!Number.isInteger(value) || value <= 0 || value > DEFAULT_IMAGE_MAX_EDGE) return null
  }
  return { format, extension, width, height }
}

/**
 * PNG：8 字节签名 + 第一个块必须是 IHDR（13 字节载荷）+ CRC32 必须对得上。
 * 校验 CRC 不是洁癖：它是"这张图的结构真的完整"最便宜的证明，
 * 少了它，把任意文件的头 24 字节改成 PNG 样子就能混进来。
 */
function readPng(bytes: Buffer): ImageHeader | null {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null
  if (bytes.readUInt32BE(8) !== 13) return null
  if (bytes.subarray(12, 16).toString('ascii') !== 'IHDR') return null
  const payload = bytes.subarray(16, 29)
  if (crc32(bytes.subarray(12, 29)) !== bytes.readUInt32BE(29)) return null

  const width = payload.readUInt32BE(0)
  const height = payload.readUInt32BE(4)
  const bitDepth = payload[8]
  const colorType = payload[9]
  // 允许的位深 / 颜色类型组合取自 PNG 规范表 11.1；压缩/滤波/隔行也只认规范值。
  const bitDepths: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }
  if (!bitDepths[colorType]?.includes(bitDepth)) return null
  if (payload[10] !== 0 || payload[11] !== 0) return null
  if (payload[12] !== 0 && payload[12] !== 1) return null

  return accept('png', 'png', width, height)
}

/** JPEG：SOI 开头，扫段找 SOFn，尺寸在段里（JPEG 允许 0xFF 填充字节，要跳过）。 */
function readJpeg(bytes: Buffer): ImageHeader | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null

  let offset = 2
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) return null
    // 段与段之间允许塞任意多个 0xFF 填充
    let marker = bytes[offset + 1]
    let cursor = offset + 1
    while (marker === 0xff && cursor + 1 < bytes.length) {
      cursor += 1
      marker = bytes[cursor]
    }
    // 无载荷的标记：TEM(01) / RSTn(D0~D7) / SOI(D8) / EOI(D9)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      offset = cursor + 1
      continue
    }
    if (marker === 0xda) return null // SOS：像素数据开始，说明之前没找到 SOF —— 不完整
    if (cursor + 4 > bytes.length) return null
    const length = bytes.readUInt16BE(cursor + 1)
    if (length < 2 || cursor + 1 + length > bytes.length) return null

    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof) {
      if (length < 8) return null
      const height = bytes.readUInt16BE(cursor + 4)
      const width = bytes.readUInt16BE(cursor + 6)
      return accept('jpeg', 'jpg', width, height)
    }
    offset = cursor + 1 + length
  }
  return null
}

/**
 * WebP：RIFF 容器。三种子格式都认：
 *   VP8 （有损）：帧头里 14 位宽高
 *   VP8L（无损）：1 + 14 + 14 位打包
 *   VP8X（扩展）：画布宽高各减一的 24 位小端
 * 认不出子格式就返回 null —— 只有 "RIFF....WEBP" 头不算图。
 */
function readWebp(bytes: Buffer): ImageHeader | null {
  // 25 字节 = RIFF 头 8 + 'WEBP' 4 + 块头 8 + VP8L 签名 1 + 位打包 4，是 VP8L 的最小完整长度
  if (bytes.length < 25) return null
  if (bytes.subarray(0, 4).toString('ascii') !== 'RIFF') return null
  if (bytes.subarray(8, 12).toString('ascii') !== 'WEBP') return null
  const riffSize = bytes.readUInt32LE(4)
  // RIFF 长度字段 = 文件总长 - 8（含填充）；对不上说明文件被截断
  if (riffSize + 8 > bytes.length) return null

  const chunk = bytes.subarray(12, 16).toString('ascii')
  if (chunk === 'VP8 ') {
    if (bytes.length < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null
    const width = bytes.readUInt16LE(26) & 0x3fff
    const height = bytes.readUInt16LE(28) & 0x3fff
    return accept('webp', 'webp', width, height)
  }
  if (chunk === 'VP8L') {
    if (bytes.length < 25 || bytes[20] !== 0x2f) return null
    const bits = bytes.readUInt32LE(21)
    const width = (bits & 0x3fff) + 1
    const height = ((bits >> 14) & 0x3fff) + 1
    return accept('webp', 'webp', width, height)
  }
  if (chunk === 'VP8X') {
    const width = (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1
    const height = (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1
    return accept('webp', 'webp', width, height)
  }
  return null
}

/** PNG 的 CRC32（IEEE 多项式），只用在 IHDR 一处。 */
const CRC_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Buffer): number {
  let c = 0xffffffff
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

// ---------------------------------------------------------------------------
// 二、内容寻址的落盘文件名
// ---------------------------------------------------------------------------

/**
 * 内容哈希（sha256 十六进制）。用作文件名 = 图片来源可追溯、重复导入不堆垃圾。
 * 实现已抽到 `main/media/store.ts`（背景图与音乐共用同一套安全零件），这里只是转出去，
 * 好让既有调用方与自检不必改。
 */
export const contentHash = sharedContentHash

/**
 * 落盘文件名 = `<sha256>.<ext>`。
 * 刻意**不用主人的原文件名**：原文件名可能带路径、带奇怪字符、还可能与别人重名。
 * 内容哈希天生满足"永不覆盖用户已有文件"（同名 = 同内容，写了也等于没写）。
 */
export function storedBackgroundFileName(bytes: Buffer, extension: KeptImageExtension): string {
  return storedFileName(bytes, extension)
}

/** 文件名是不是"导入的图"（64 位十六进制 + 允许的扩展名）。内置图（bg-*.png）不算。 */
export function isStoredBackgroundFile(name: string): boolean {
  return isStoredMediaFile(name, KEPT_IMAGE_EXTENSIONS)
}

// ---------------------------------------------------------------------------
// 三、标识 → 绝对路径（穿越拦截的唯一闸口）
// ---------------------------------------------------------------------------

/**
 * 把一个背景图文件名解析成目录内的绝对路径。
 *
 * 实现走 `main/media/store.ts` 的 `resolveMediaFile`（背景图与音乐共用那一道关卡，
 * 免得两份白名单各自漂移）：单路径段 → 名字白名单 → resolve 前缀校验。
 */
export function resolveBackgroundFile(directory: string, name: string): string | null {
  return resolveMediaFile(directory, name, isAllowedBackgroundName)
}

/** 允许出现在背景图目录里的两种文件名：两套内置默认图，或内容寻址的导入图。 */
export function isAllowedBackgroundName(name: string): boolean {
  return name === 'bg-mygo.png' || name === 'bg-mujica.png' || isStoredBackgroundFile(name)
}
