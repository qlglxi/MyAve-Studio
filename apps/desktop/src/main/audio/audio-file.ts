/**
 * 背景音乐 · 纯逻辑（P2-T07）
 *
 * 与背景图（backgrounds/image.ts）同一套做法：**不 import electron、不碰 SQL**，
 * 只做能独立自检的几件事：
 *   1. 按**魔术字节**认容器格式（mp3 / wav / flac），不看扩展名；
 *   2. 校验结构（WAV 要真有 RIFF/WAVE 头、FLAC 第一块必须是 STREAMINFO、MP3 要能跳到帧同步）；
 *   3. 体积上限、允许的扩展名；
 *   4. 名字白名单与路径穿越拦截（共用 main/media/store.ts 的那道闸）。
 *
 * 为什么必须认真格式：PRD 明写"损坏或不可解码文件给出提示并跳过"。
 * 只看后缀的话，把 myave.db 改名成 .mp3 就能进目录，然后渲染层的 <audio> 解码失败 ——
 * 用户看到的是"导入成功了但放不响"，那是比报错更糟的体验。
 *
 * 为什么这里**不算时长**：时长的权威来源是渲染层 <audio> 的 loadedmetadata（真解码出来的），
 * 主进程按文件头估算只会在 VBR 文件上撒谎。所以宁可不算。
 */
import { KEPT_AUDIO_EXTENSIONS, MAX_AUDIO_BYTES, type AudioFormat, type KeptAudioExtension } from '../../shared/audio'
import { isStoredMediaFile, resolveMediaFile } from '../media/store'

/** 解出来的音频头信息。 */
export interface AudioHeader {
  /** 容器格式 */
  format: AudioFormat
  /** 与格式对应的落盘扩展名 */
  extension: KeptAudioExtension
}

/** 允许导入的音频后缀（小写）；认不出返回 null。 */
export function extensionOfAudio(name: string): KeptAudioExtension | null {
  const match = /\.([A-Za-z0-9]+)$/.exec(String(name).trim())
  if (!match) return null
  const ext = match[1].toLowerCase()
  return (KEPT_AUDIO_EXTENSIONS as readonly string[]).includes(ext) ? (ext as KeptAudioExtension) : null
}

/** 按内容认格式（不看扩展名）。认不出返回 null（不抛错：调用方要的就是布尔判断）。 */
export function detectAudioExtension(bytes: Buffer): KeptAudioExtension | null {
  return inspectAudioBytes(bytes)?.extension ?? null
}

/**
 * 解出音频头信息。三种格式各查各的结构；任何一步对不上就返回 null。
 *
 * 三种检查的强度是**故意不完全一样**的（如实写在这里，免得以后误以为都很严）：
 *   · WAV  —— 最强：RIFF/WAVE 头 + 能走完块结构、找到 fmt 与 data 两块；
 *   · FLAC —— 强：'fLaC' + 第一个元数据块必须是 STREAMINFO(type 0) 且长度 34；
 *   · MP3  —— 中：跳过 ID3v2 标签（按 synchsafe 长度）后必须能对上一个**合法的帧头**
 *             （版本/层/码率/采样率位都不能是保留值）。MP3 没有"文件头"这种强结构，
 *             这是不引入解码库能做的极限；真正的"能不能播"由渲染层解码那一步兜底。
 */
export function inspectAudioBytes(bytes: Buffer): AudioHeader | null {
  if (!Buffer.isBuffer(bytes) || bytes.length < 16) return null
  const wav = readWav(bytes)
  if (wav) return wav
  const flac = readFlac(bytes)
  if (flac) return flac
  return readMp3(bytes)
}

/** 体积上限统一在这里判（错误信息里要说清楚"多大"）。 */
export function tooLarge(bytes: number): boolean {
  return bytes > MAX_AUDIO_BYTES
}

/** WAV：RIFF 容器 + WAVE 标识 + 能走完块结构找到 fmt / data。 */
function readWav(bytes: Buffer): AudioHeader | null {
  if (bytes.length < 44) return null
  if (bytes.subarray(0, 4).toString('ascii') !== 'RIFF') return null
  if (bytes.subarray(8, 12).toString('ascii') !== 'WAVE') return null
  // RIFF 长度字段 = 文件总长 - 8；对不上说明文件被截断
  if (bytes.readUInt32LE(4) + 8 > bytes.length) return null

  let offset = 12
  let sawFmt = false
  let sawData = false
  while (offset + 8 <= bytes.length) {
    const id = bytes.subarray(offset, offset + 4).toString('ascii')
    const size = bytes.readUInt32LE(offset + 4)
    const body = offset + 8
    if (body + size > bytes.length) {
      // data 块可能不写满长度（流式写出的 wav），只在"完全越界且不是 data"时判失败
      if (id !== 'data') return null
      sawData = true
      break
    }
    if (id === 'fmt ') {
      if (size < 16) return null
      sawFmt = true
    } else if (id === 'data') {
      sawData = true
    }
    offset = body + size + (size % 2) // 块按偶数对齐
  }
  if (!sawFmt || !sawData) return null
  return { format: 'wav', extension: 'wav' }
}

/** FLAC：'fLaC' + 第一块必须是 STREAMINFO（type 0、长度 34）。 */
function readFlac(bytes: Buffer): AudioHeader | null {
  if (bytes.length < 4 + 4 + 34) return null
  if (bytes.subarray(0, 4).toString('ascii') !== 'fLaC') return null
  const header = bytes[4]
  const type = header & 0x7f
  const length = (bytes[5] << 16) | (bytes[6] << 8) | bytes[7]
  if (type !== 0) return null
  if (length !== 34) return null
  // STREAMINFO 里的采样率 / 声道数 / 位深不能是明显非法的值
  const info = bytes.subarray(8, 42)
  const sampleRate = (info[10] << 12) | (info[11] << 4) | (info[12] >> 4)
  const channels = ((info[12] >> 1) & 0x07) + 1
  const bitsPerSample = (((info[12] & 0x01) << 4) | (info[13] >> 4)) + 1
  if (sampleRate <= 0 || sampleRate > 655350) return null
  if (channels < 1 || channels > 8) return null
  if (bitsPerSample < 4 || bitsPerSample > 32) return null
  return { format: 'flac', extension: 'flac' }
}

/**
 * MP3：跳过 ID3v2（如果有）之后必须对上一个合法帧头。
 * 帧头 4 字节：11 位同步 + 版本 + 层 + 保护位 + 码率索引 + 采样率索引 + 填充 + …
 */
function readMp3(bytes: Buffer): AudioHeader | null {
  let offset = 0
  if (bytes.length > 10 && bytes.subarray(0, 3).toString('ascii') === 'ID3') {
    // ID3v2 长度是 4 个 synchsafe 字节（每字节只用低 7 位）
    const size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f)
    offset = 10 + size
    if (offset + 4 > bytes.length) return null
  }
  // 允许帧前少量填充字节（有些编码器会留）
  for (let i = offset; i < Math.min(offset + 4096, bytes.length - 4); i += 1) {
    if (bytes[i] === 0xff && (bytes[i + 1] & 0xe0) === 0xe0 && isLegalMp3FrameHeader(bytes, i)) {
      return { format: 'mp3', extension: 'mp3' }
    }
  }
  return null
}

function isLegalMp3FrameHeader(bytes: Buffer, i: number): boolean {
  const b1 = bytes[i + 1]
  const b2 = bytes[i + 2]
  const version = (b1 >> 3) & 0x03 // 01 = 保留
  const layer = (b1 >> 1) & 0x03 // 00 = 保留
  const bitrate = (b2 >> 4) & 0x0f // 1111 = 非法
  const sampleRate = (b2 >> 2) & 0x03 // 11 = 保留
  if (version === 0x01) return false
  if (layer === 0x00) return false
  if (bitrate === 0x0f || bitrate === 0x00) return false // 0 = "free"，无法据此判长度，也当非法
  if (sampleRate === 0x03) return false
  return true
}

/** 文件名是不是"导入的音频"（64 位十六进制 + 允许扩展名）。内置曲（theme-*.wav）不算。 */
export function isStoredAudioFile(name: string): boolean {
  return isStoredMediaFile(name, KEPT_AUDIO_EXTENSIONS)
}

/** 允许出现在音频目录里的两种名字：两套内置曲子（三个扩展名都认），或内容寻址的导入曲。 */
export function isAllowedAudioName(name: string): boolean {
  if (/^theme-(mygo|mujica)\.(mp3|wav|flac)$/.test(name)) return true
  return isStoredAudioFile(name)
}

/** 标识/文件名 → 目录内绝对路径（走 store 那道白名单关卡）。 */
export function resolveAudioFile(directory: string, name: string): string | null {
  return resolveMediaFile(directory, name, isAllowedAudioName)
}
