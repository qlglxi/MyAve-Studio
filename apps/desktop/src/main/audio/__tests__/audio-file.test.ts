/**
 * 背景音乐纯逻辑自检（P2-T07）
 *
 * 被测模块 `audio/audio-file.ts` **不 import electron**，只做
 * 「按魔术字节认 mp3 / wav / flac + 校验结构 + 名字白名单 + 路径穿越拦截」，
 * 所以在普通 node 里跑得动（真库 + 真协议那段走 electron 探针 scripts/audio-probe.cjs）。
 *
 * 这里造的样例都是**真结构**，不是"前 4 个字节对就算数"：
 *   · WAV  —— 完整 RIFF/WAVE 头 + fmt + data 两块；
 *   · FLAC —— 'fLaC' + STREAMINFO（长度 34，采样率/声道/位深都在合法区间）；
 *   · MP3  —— 合法帧头（含 ID3v2 标签那一版，验证"按 synchsafe 长度跳过标签再找帧同步"）。
 * 因为被测代码要查结构，假头骗不过去。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import {
  detectAudioExtension,
  extensionOfAudio,
  inspectAudioBytes,
  isAllowedAudioName,
  isStoredAudioFile,
  resolveAudioFile,
  tooLarge
} from '../audio-file'
import { MAX_AUDIO_BYTES } from '../../../shared/audio'

// ---------------------------------------------------------------------------
// 样例音频构造
// ---------------------------------------------------------------------------

/** 一个结构合法的 WAV：RIFF/WAVE + fmt(16) + data。 */
function makeWav(samples = 64): Buffer {
  const dataSize = samples * 2 // 16 位单声道
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16) // fmt 块长度
  buf.writeUInt16LE(1, 20) // PCM
  buf.writeUInt16LE(1, 22) // 单声道
  buf.writeUInt32LE(44100, 24) // 采样率
  buf.writeUInt32LE(88200, 28) // 字节率
  buf.writeUInt16LE(2, 32) // 块对齐
  buf.writeUInt16LE(16, 34) // 位深
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataSize, 40)
  return buf
}

/** 一个结构合法的 FLAC：'fLaC' + STREAMINFO（34 字节）+ 若干帧字节。 */
function makeFlac(frames = 32): Buffer {
  const header = Buffer.alloc(4)
  header[0] = 0x80 // 最后一块元数据 + 类型 0（STREAMINFO）
  header.writeUIntBE(34, 1, 3) // 长度 34
  const info = Buffer.alloc(34)
  info.writeUInt16BE(4096, 0) // min blocksize
  info.writeUInt16BE(4096, 2) // max blocksize
  // 采样率 44100（20 位）| 声道-1=1（3 位）| 位深-1=15（5 位）| 总采样数（36 位）
  info[10] = (44100 >> 12) & 0xff
  info[11] = (44100 >> 4) & 0xff
  info[12] = ((44100 & 0x0f) << 4) | ((2 - 1) << 1) | (((16 - 1) >> 4) & 0x01)
  info[13] = (((16 - 1) & 0x0f) << 4) | ((4096 >> 32) & 0x0f)
  info[14] = (4096 >> 24) & 0xff
  info[15] = (4096 >> 16) & 0xff
  info[16] = (4096 >> 8) & 0xff
  info[17] = 4096 & 0xff
  return Buffer.concat([Buffer.from('fLaC', 'ascii'), header, info, Buffer.alloc(frames, 0x11)])
}

/** 一个合法的 MPEG-1 Layer III 帧头（128kbps / 44.1kHz / 无填充）。 */
function mp3FrameHeader(): Buffer {
  return Buffer.from([0xff, 0xfb, 0x90, 0x00])
}

/** 裸帧头（没有 ID3 标签）。 */
function makeMp3(): Buffer {
  return Buffer.concat([mp3FrameHeader(), Buffer.alloc(417 - 4)])
}

/** 带 ID3v2.3 标签的 MP3：标签长度 100 字节，之后才是帧。 */
function makeMp3WithId3(): Buffer {
  const tag = Buffer.alloc(10 + 100)
  tag.write('ID3', 0, 'ascii')
  tag[3] = 3 // 版本 2.3
  tag[4] = 0
  tag[5] = 0 // 无扩展头 / 无实验位
  // synchsafe：每字节只用低 7 位
  tag[6] = 0
  tag[7] = 0
  tag[8] = 0
  tag[9] = 100
  return Buffer.concat([tag, makeMp3()])
}

// ---------------------------------------------------------------------------

test('三种格式按魔术字节认出来（与文件名后缀无关）', () => {
  assert.equal(detectAudioExtension(makeWav()), 'wav')
  assert.equal(detectAudioExtension(makeFlac()), 'flac')
  assert.equal(detectAudioExtension(makeMp3()), 'mp3')
  assert.equal(detectAudioExtension(makeMp3WithId3()), 'mp3', '带 ID3v2 标签的也要认出来')
  assert.deepEqual(inspectAudioBytes(makeWav())?.format, 'wav')
  assert.deepEqual(inspectAudioBytes(makeFlac())?.format, 'flac')
  assert.deepEqual(inspectAudioBytes(makeMp3())?.format, 'mp3')
})

test('认不出的内容一律拒绝：空 / 纯文本 / 图片改后缀 / 被截断的容器', () => {
  assert.equal(detectAudioExtension(Buffer.alloc(0)), null)
  assert.equal(detectAudioExtension(Buffer.from('这不是音频，只是一段文字而已', 'utf8')), null)
  // 把 PNG 改名成 .mp3：内容说了算
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)])
  assert.equal(detectAudioExtension(png), null)
  // WAV 被截到只剩 20 字节
  assert.equal(detectAudioExtension(makeWav().subarray(0, 20)), null)
  // FLAC 的 STREAMINFO 块长度写错（不是 34）
  const badFlac = makeFlac()
  badFlac.writeUIntBE(20, 5, 3)
  assert.equal(detectAudioExtension(badFlac), null)
  // FLAC 第一个元数据块类型不是 STREAMINFO（改成 1 = PADDING）
  const badType = makeFlac()
  badType[4] = 0x81
  assert.equal(detectAudioExtension(badType), null)
})

test('MP3 的帧头校验真的在查位：保留版本 / 保留层 / 非法码率都要拒', () => {
  const bad = [
    [0xff, 0xf9, 0x90, 0x00], // 版本 01 = 保留
    [0xff, 0xf8, 0x90, 0x00], // 层 00 = 保留
    [0xff, 0xfb, 0xf0, 0x00], // 码率 1111 = 非法
    [0xff, 0xfb, 0x9c, 0x00] // 采样率 11 = 保留
  ]
  for (const head of bad) {
    const bytes = Buffer.concat([Buffer.from(head), Buffer.alloc(64)])
    assert.equal(detectAudioExtension(bytes), null, '必须拒绝帧头 ' + head.map((b) => b.toString(16)).join(' '))
  }
})

test('后缀白名单：只认 mp3 / wav / flac（大小写不敏感），别的返回 null', () => {
  assert.equal(extensionOfAudio('曲子.mp3'), 'mp3')
  assert.equal(extensionOfAudio('曲子.WAV'), 'wav')
  assert.equal(extensionOfAudio('a.b.flac'), 'flac')
  assert.equal(extensionOfAudio('曲子.mp4'), null)
  assert.equal(extensionOfAudio('曲子.m4a'), null)
  assert.equal(extensionOfAudio('没有后缀'), null)
})

test('体积上限：刚好等于上限不算超，超一字节就算', () => {
  assert.equal(tooLarge(MAX_AUDIO_BYTES), false)
  assert.equal(tooLarge(MAX_AUDIO_BYTES + 1), true)
})

test('名字白名单：内容寻址的导入曲算，内置曲名也算；别的一律不算', () => {
  const hashName = 'a'.repeat(64) + '.flac'
  assert.equal(isStoredAudioFile(hashName), true)
  assert.equal(isStoredAudioFile('theme-mygo.wav'), false, '内置曲不算"导入的"（不能被当用户文件删掉）')
  assert.equal(isStoredAudioFile('../myave.db'), false)
  assert.equal(isStoredAudioFile('a'.repeat(64) + '.mp4'), false)

  assert.equal(isAllowedAudioName('theme-mygo.mp3'), true)
  assert.equal(isAllowedAudioName('theme-mujica.flac'), true)
  assert.equal(isAllowedAudioName('theme-other.wav'), false)
  assert.equal(isAllowedAudioName('theme-mygo.ogg'), false)
  assert.equal(isAllowedAudioName(hashName), true)
})

test('路径穿越：只有"目录内的单个合法文件名"能过，其余全拒', () => {
  const dir = join('D:', '916', 'apps', 'desktop', 'assets', 'audio')
  const hashName = 'b'.repeat(64) + '.mp3'
  assert.equal(resolveAudioFile(dir, 'theme-mygo.wav'), join(dir, 'theme-mygo.wav'))
  assert.equal(resolveAudioFile(dir, hashName), join(dir, hashName))

  const evil = [
    '../myave.db',
    '..\\myave.db',
    'sub/theme-mygo.wav',
    '/etc/passwd',
    'C:\\Windows\\win.ini',
    'theme-mygo.wav\u0000.txt',
    '',
    'theme-mygo.exe'
  ]
  for (const name of evil) {
    assert.equal(resolveAudioFile(dir, name), null, '必须拒绝：' + JSON.stringify(name))
  }
  assert.equal(resolveAudioFile('', 'theme-mygo.wav'), null, '空目录也不行')
})
