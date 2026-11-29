/**
 * 自定义协议 `myave-audio://`（P2-T07）· 渲染层取音频的唯一入口
 *
 * 和背景图（`backgrounds/protocol.ts`）一样，这里只是薄包装：
 * 协议特权、响应构造、404 语义都在 `main/media/protocol.ts`（两个 scheme 共用一份）。
 * 音乐这一侧的专属规则：
 *   · 地址形状：`myave-audio://track/<一个标识>` → `audio/runtime.ts` 的 parseAudioProtocolUrl；
 *   · 目录白名单：只可能在 `assets/audio`（内置两首）或 `<userData>/audio`（导入的曲子）里命中；
 *   · 名字白名单：`audio/audio-file.ts` 的 isAllowedAudioName。
 *
 * ⚠️ 已知的简化：本协议**不处理 Range 请求**（一律回 200 + 整段字节）。
 * 播放/暂停/音量/循环都不需要它；哪天要做"拖动进度条"，就在这里按 Range 头回 206 —— 
 * 那时要把 handler 的入参从"URL"扩成"URL + headers"，背景图那边不受影响。
 */
import { AUDIO_PROTOCOL } from '../../shared/audio'
import {
  attachMediaProtocol,
  describeMediaProtocol,
  fetchMediaThroughProtocol,
  registerMediaScheme
} from '../media/protocol'
import type { AudioRequestHandler } from './runtime'

/** 登记协议特权。**必须在 app ready 之前调**（Electron 的硬要求，ready 之后再调会抛错）。 */
export function registerAudioScheme(): void {
  registerMediaScheme(AUDIO_PROTOCOL)
}

/** 把运行时给的处理器挂到协议上；返回反注册函数。 */
export function attachAudioProtocol(handler: AudioRequestHandler): () => void {
  return attachMediaProtocol(AUDIO_PROTOCOL, handler, '音乐')
}

/** 供自检判断"这个协议到底通不通"用的描述。 */
export function describeAudioProtocol(): { scheme: string; handled: boolean; isPackaged: boolean } {
  return describeMediaProtocol(AUDIO_PROTOCOL)
}

/** 主进程侧自取一份音频（和渲染层走同一条协议路径 —— 自检用）。 */
export function fetchAudioThroughProtocol(url: string): Promise<{ status: number; bytes: number; type: string }> {
  return fetchMediaThroughProtocol(url)
}
