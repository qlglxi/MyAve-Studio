/**
 * 自定义协议 `myave-shot://`（P3-T03）· 渲染层看画面的唯一入口
 *
 * 和背景图 / 音乐那两条一样，这里只是薄薄一层包装：
 * 协议特权、响应构造、404 语义都在 `main/media/protocol.ts`（一份实现，别抄第二份）。
 *
 * 这一侧专属的规则都在 `main/lines/shots.ts`：
 *   · 地址形状 `myave-shot://frame/<URL 编码的相对路径>`；
 *   · 只服务主人选的那个帧图目录，路径穿越一律 404；
 *   · 只服务 jpg / jpeg / png / webp。
 */
import { SHOT_PROTOCOL } from '../../shared/lines-shot'
import { attachMediaProtocol, describeMediaProtocol, registerMediaScheme } from '../media/protocol'

/** 登记协议特权。**必须在 app ready 之前调**。 */
export function registerShotScheme(): void {
  registerMediaScheme(SHOT_PROTOCOL)
}

/** 把服务挂到协议上；返回反注册函数。 */
export function attachShotProtocol(handler: (requestUrl: string) => { body: Buffer; contentType: string } | null): () => void {
  return attachMediaProtocol(SHOT_PROTOCOL, handler, '画面')
}

/** 供自检判断"协议到底通不通"用的描述。 */
export function describeShotProtocol(): { scheme: string; handled: boolean; isPackaged: boolean } {
  return describeMediaProtocol(SHOT_PROTOCOL)
}