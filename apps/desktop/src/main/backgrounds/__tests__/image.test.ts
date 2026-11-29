/**
 * 背景图纯逻辑自检（P2-T06）
 *
 * 为什么这些能进 `npm test`：本文件被测的模块（backgrounds/image.ts）**不 import electron**，
 * 只做「按魔术字节认格式 + 解头部尺寸 + 算内容哈希 + 解析绝对路径」这四件纯事，
 * 所以在普通 node 里跑得动（better-sqlite3 那部分另走 electron 探针，不进这里）。
 *
 * 这里造的样例图是**真结构**（PNG 的 IHDR 带真 CRC32、JPEG 走真段结构、WebP 是真 RIFF 头），
 * 不是"前 8 个字节对就算数" —— 因为被测代码要解析尺寸，假头骗不过去。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_IMAGE_MAX_EDGE,
  KEPT_IMAGE_EXTENSIONS,
  MAX_IMAGE_BYTES,
  detectImageExtension,
  inspectImageBytes,
  isStoredBackgroundFile,
  resolveBackgroundFile,
  storedBackgroundFileName
} from '../image'

// ---------------------------------------------------------------------------
// 样例图构造：三种格式各造一个**结构合法**的最小文件
// ---------------------------------------------------------------------------

/** PNG 的 IHDR 里带 CRC32，手写固定值容易被"CRC 不校验"的实现蒙混过关，所以这里现算。 */
const CRC_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, payload: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(payload.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), payload])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([length, body, crc])
}

function makePng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    Buffer.from([0, 0, 0, 0]) // IEND 的"长度 0"占位（本探针不解 IEND，仅为看起来完整）
  ])
}

/** 一个 SOF0 段（含宽高）+ EOI，够走完"扫段找尺寸"那条路径。 */
function makeJpeg(width: number, height: number): Buffer {
  const sof = Buffer.alloc(2 + 6 + 3)
  sof.writeUInt16BE(sof.length, 0) // 段长 = 长度字段自身 + 载荷
  sof[2] = 8 // 精度
  sof.writeUInt16BE(height, 3)
  sof.writeUInt16BE(width, 5)
  sof[7] = 3 // 三个分量
  sof[8] = 1
  sof[9] = 0x11
  sof[10] = 0
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), // SOI
    Buffer.from([0xff, 0xe0, 0x00, 0x10]), // APP0
    Buffer.from('JFIF\0', 'ascii'),
    Buffer.from([0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]),
    Buffer.from([0xff, 0xc0]), // SOF0
    sof,
    Buffer.from([0xff, 0xd9]) // EOI
  ])
}

function makeWebpVp8l(width: number, height: number): Buffer {
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)
  const chunk = Buffer.alloc(8 + 5)
  chunk.write('VP8L', 0, 'ascii')
  chunk.writeUInt32LE(5, 4) // 载荷长度 = 1 字节签名 + 4 字节位打包
  chunk[8] = 0x2f // VP8L 签名
  chunk.writeUInt32LE(bits >>> 0, 9)
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), chunk])
  const riff = Buffer.alloc(8)
  riff.write('RIFF', 0, 'ascii')
  riff.writeUInt32LE(body.length, 4)
  return Buffer.concat([riff, body])
}

// ---------------------------------------------------------------------------

test('三种格式按魔术字节认出扩展名（与文件名后缀无关）', () => {
  assert.deepEqual([...KEPT_IMAGE_EXTENSIONS], ['png', 'jpg', 'webp'])
  assert.equal(detectImageExtension(makePng(4, 4)), 'png')
  assert.equal(detectImageExtension(makeJpeg(4, 4)), 'jpg')
  assert.equal(detectImageExtension(makeWebpVp8l(4, 4)), 'webp')
})

test('认不出的内容一律拒绝：空 / 纯文本 / 改头换面的垃圾 / zip', () => {
  assert.equal(detectImageExtension(Buffer.alloc(0)), null)
  assert.equal(detectImageExtension(Buffer.from('not an image at all', 'utf8')), null)
  assert.equal(detectImageExtension(Buffer.from([0xff, 0xd8, 0x00, 0x00, 0x00, 0x00])), null, '截断的 JPEG 不算图')
  assert.equal(detectImageExtension(Buffer.from('PK\u0003\u0004' + 'x'.repeat(32), 'utf8')), null)
  // GIF 也是图，但任务书只要求 png/jpg/webp —— 多认一种等于放宽白名单，明确拒绝
  assert.equal(detectImageExtension(Buffer.from('GIF89a' + '\u0000'.repeat(16), 'binary')), null)
})

test('解头部拿到真尺寸（PNG / JPEG / WebP-VP8L）', () => {
  assert.deepEqual(inspectImageBytes(makePng(1920, 1080)), { format: 'png', extension: 'png', width: 1920, height: 1080 })
  assert.deepEqual(inspectImageBytes(makeJpeg(640, 360)), { format: 'jpeg', extension: 'jpg', width: 640, height: 360 })
  assert.deepEqual(inspectImageBytes(makeWebpVp8l(800, 600)), { format: 'webp', extension: 'webp', width: 800, height: 600 })
})

test('极端宽高比照样能解出来（等比缩放不裁切的前提就是"尺寸要读得准"）', () => {
  const tall = inspectImageBytes(makePng(1, 20000))
  assert.deepEqual([tall?.width, tall?.height], [1, 20000])
  const wide = inspectImageBytes(makeJpeg(20000, 1))
  assert.deepEqual([wide?.width, wide?.height], [20000, 1])
})

test('头部结构不对 / 尺寸为 0 / 超过上限的图，一律判为无效并给出原因', () => {
  const badCrc = makePng(4, 4)
  badCrc[badCrc.length - 1] ^= 0xff
  assert.equal(inspectImageBytes(Buffer.from(badCrc.subarray(0, 8))), null, '只有 8 字节签名不算图')

  const zero = makePng(0, 10)
  assert.equal(inspectImageBytes(zero), null)

  const huge = makePng(DEFAULT_IMAGE_MAX_EDGE + 1, 100)
  assert.equal(inspectImageBytes(huge), null)
  const hugeHeight = makePng(100, DEFAULT_IMAGE_MAX_EDGE + 1)
  assert.equal(inspectImageBytes(hugeHeight), null)

  const truncatedJpeg = makeJpeg(10, 10).subarray(0, 6)
  assert.equal(inspectImageBytes(truncatedJpeg), null)
})

test('文件体积上限是个明确常数，且远大于两套内置占位图的体积', () => {
  assert.equal(typeof MAX_IMAGE_BYTES, 'number')
  assert.ok(MAX_IMAGE_BYTES >= 8 * 1024 * 1024, '上限太小会把主人正常拍的图拒之门外')
  assert.ok(MAX_IMAGE_BYTES <= 64 * 1024 * 1024, '上限太大等于没上限')
})

test('存盘文件名 = 内容哈希 + 扩展名（同样的内容永远同一个名字：不覆盖、不重复堆）', () => {
  const png = makePng(4, 4)
  const first = storedBackgroundFileName(png, 'png')
  const second = storedBackgroundFileName(Buffer.from(png), 'png')
  assert.equal(first, second, '同样的字节进去，名字必须一模一样（重复导入不会堆第二份）')
  assert.match(first, /^[0-9a-f]{64}\.png$/)
  // 哈希认内容、扩展名认格式：JPEG 的字节 + jpg 后缀
  assert.match(storedBackgroundFileName(makeJpeg(4, 4), 'jpg'), /^[0-9a-f]{64}\.jpg$/)
  assert.equal(storedBackgroundFileName(png, 'webp').endsWith('.webp'), true)
  assert.equal(isStoredBackgroundFile(first), true)
  assert.equal(isStoredBackgroundFile('../myave.db'), false)
  assert.equal(isStoredBackgroundFile('bg-mygo.png'), false, '内置图不算"已导入"（不能被当作用户文件删掉）')
  assert.equal(isStoredBackgroundFile(''), false)
})

test('解析背景图绝对路径：目录内的放行，路径穿越一律拒绝', () => {
  const dir = 'D:\\916\\apps\\desktop\\assets\\theme'
  assert.equal(resolveBackgroundFile(dir, 'bg-mygo.png'), 'D:\\916\\apps\\desktop\\assets\\theme\\bg-mygo.png')
  const hashName = 'a'.repeat(64) + '.png'
  assert.equal(resolveBackgroundFile(dir, hashName), dir + '\\' + hashName)

  for (const evil of [
    '../myave.db',
    '..\\..\\db\\myave.db',
    '../../db/myave.db',
    'sub/bg.png',
    'sub\\bg.png',
    'x/../../db/myave.db',
    '',
    '   ',
    'bg-mygo.exe',
    '/etc/passwd',
    'bg-mygo.png.',
    'con.png',
    'bg mygo.png',
    'bg-mygo.png\u0000.txt'
  ]) {
    assert.equal(resolveBackgroundFile(dir, evil), null, `必须拒绝：${JSON.stringify(evil)}`)
  }
})

test('内置图位只认两套主题各自那一个文件名，别的名字不给过', () => {
  const dir = 'D:\\916\\assets'
  // 内置图就是普通 png，只是必须叫 bg-mygo.png / bg-mujica.png
  assert.equal(resolveBackgroundFile(dir, 'bg-mujica.png'), dir + '\\bg-mujica.png')
  assert.equal(resolveBackgroundFile(dir, 'bg-other.png'), null)
  assert.equal(resolveBackgroundFile(dir, 'bg-mygo.webp'), null)
})
