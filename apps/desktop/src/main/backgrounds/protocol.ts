/**
 * 自定义协议 `myave-bg://`（P2-T06）· 渲染层取图的唯一入口
 *
 * 本文件现在只是**薄薄一层包装**：协议特权、响应构造、404 语义这些两个 scheme 都要用的东西
 * 已经抽到 `main/media/protocol.ts`（背景图与音乐共用一份，免得两份权限配置各自漂移）。
 * 保留这层包装是为了让既有引用（main/index.ts、探针、自检）不必改名。
 *
 * 背景图这一侧的专属规则只有三条，都在别的文件里：
 *   · 地址形状：`myave-bg://image/<一个标识>` → `backgrounds/runtime.ts` 的 parseProtocolUrl；
 *   · 目录白名单：只可能在 `assets/theme`（内置两套）或 `<userData>/backgrounds`（导入的图）里命中；
 *   · 名字白名单：`backgrounds/image.ts` 的 isAllowedBackgroundName。
 * 于是 `myave-bg://image/..%2F..%2F..%2Fdb%2Fmyave.db` 这类穿越尝试拿到的是 404，而不是主人的库文件。
 */
import { BACKGROUND_PROTOCOL } from '../../shared/backgrounds'
import {
  attachMediaProtocol,
  describeMediaProtocol,
  fetchMediaThroughProtocol,
  registerMediaScheme
} from '../media/protocol'
import type { ProtocolRequestHandler } from './runtime'

/** 登记协议特权。**必须在 app ready 之前调**（Electron 的硬要求，ready 之后再调会抛错）。 */
export function registerBackgroundScheme(): void {
  registerMediaScheme(BACKGROUND_PROTOCOL)
}

/** 把运行时给的处理器挂到协议上；返回反注册函数。 */
export function attachBackgroundProtocol(handler: ProtocolRequestHandler): () => void {
  return attachMediaProtocol(BACKGROUND_PROTOCOL, handler, '背景图')
}

/** 供自检判断"这个协议到底通不通"用的描述（真跑一次 fetch 在探针里，这里只报登记状态）。 */
export function describeBackgroundProtocol(): { scheme: string; handled: boolean; isPackaged: boolean } {
  return describeMediaProtocol(BACKGROUND_PROTOCOL)
}

/** 主进程侧自取一张背景图（和渲染层走同一条协议路径 —— 自检用）。 */
export function fetchBackgroundThroughProtocol(url: string): Promise<{ status: number; bytes: number; type: string }> {
  return fetchMediaThroughProtocol(url)
}
