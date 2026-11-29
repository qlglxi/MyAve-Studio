/**
 * 自定义协议 · 公共实现（背景图 `myave-bg://` 与音乐 `myave-audio://` 共用）
 *
 * 为什么非要走自定义协议，而不是「preload 传个路径让 <img>/<audio> 直接读」：
 *   - 渲染层的 `file://` 被 `webSecurity` 挡着，而且一旦允许读 file:// 就等于把整块盘开了口子；
 *   - 把图片/音频读成 base64 塞进 IPC 也行，但背景图是 MB 级、一首曲子几十 MB，
 *     每次走一次 IPC 又慢又占内存；
 *   - 自定义协议的好处是**地址由主进程解释**：渲染层拿到的是 `myave-bg://image/<标识>`，
 *     它没有任何办法让主进程去读别的文件 —— 除非主进程自己点头。
 *
 * 每个 scheme 的安全设计（三层，缺一不可）：
 *   1. **协议特权**：必须 `registerSchemesAsPrivileged`，且必须在 app ready **之前** 调
 *      （`standard` + `secure` + `supportFetchAPI` + `corsEnabled` + `stream`）。
 *   2. **地址形状白名单**：只认 `<scheme>://<host>/<一个标识>`，别的一律 404
 *      （规则在 media/store.ts 的 parseMediaProtocolUrl，两个 scheme 共用同一份）。
 *   3. **目录白名单**：标识最终由各模块的运行时解析，只可能在 `assets/**`（内置）或
 *      `<userData>/<子目录>`（导入）里命中，目录外一律 404。
 *
 * ⚠️ 调用时机有个连带后果：真 main 一旦引入本模块，就**必须**在 app ready 之前 require
 * `out/main/index.js`。曾经有探针（capture-manual-shots.cjs）是在 `app.whenReady().then()` 里
 * require 的，加了协议之后必然抛 "should be called before app is ready"（2026-10-13 修）。
 *
 * ⚠️ 渲染层 `fetch()` 取不到这些地址（file:// 不透明源的 CORS 检查过不去，报 "Failed to fetch"），
 * 而 `<img src>` / `<audio src>` 不受 CORS 限制、能正常加载 —— 界面本来就只用这两种标签，
 * 所以这是预期状态：**不要**为了"让 fetch 通"去加 access-control-allow-origin。
 * 自检（探针）要在主进程侧校验状态码与字节，用 `net.fetch`（走的是同一个处理器）。
 *
 * 本文件 import electron，所以只在主进程跑；地址解析那段纯逻辑在 media/store.ts 里，
 * 用普通 node 就能自检。
 */
import { app, net, protocol } from 'electron'
import type { MediaRequestHandler } from './store'

/** 登记一个 scheme 的特权。**必须在 app ready 之前调**（Electron 的硬要求）。 */
export function registerMediaScheme(scheme: string): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme,
      privileges: {
        // standard：按 http 那套 URL 语义解析（host + path），地址形状才可预期；
        // secure：算作安全来源，渲染层才肯在 file:///https 上下文里加载它；
        // supportFetchAPI：主进程的 net.fetch 能取它（探针按这条路验状态码与字节）；
        // corsEnabled：允许跨源取字节；
        // stream：按流返回（大文件不必整块进内存）。
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true
      }
    }
  ])
}

/**
 * 把运行时给的处理器挂到协议上。
 * 处理器返回 null = 拒绝（404）；**不把"拒绝的原因"回给渲染层**——
 * 对取不到的东西只说"没有"，别用错误信息把目录结构透出去。
 */
export function attachMediaProtocol(scheme: string, handler: MediaRequestHandler, what: string): () => void {
  protocol.handle(scheme, async (request) => {
    try {
      const hit = handler(request.url)
      if (!hit) {
        return new Response(`${what}不存在`, { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
      }
      return new Response(new Uint8Array(hit.body), {
        status: 200,
        headers: {
          // 类型由处理器按**解析出来的文件**给（内置位的地址里没有扩展名，按地址猜会猜成 octet-stream）
          'content-type': hit.contentType,
          // 内容寻址：同一地址永远同一字节，改文件会换地址，所以这里不需要长缓存
          'cache-control': 'no-cache'
        }
      })
    } catch {
      // 处理器内部的意外（读盘失败等）同样不往上抛：抛出去会让渲染层看到一个协议错误，
      // 界面那边就成了"破图"/"放不响"。这里统一按"没这个文件"处理，界面画提示。
      return new Response(`${what}读取失败`, { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    }
  })

  return () => {
    protocol.unhandle(scheme)
  }
}

/** 供自检判断"这个协议到底通不通"用的描述（真跑一次 fetch 在探针里，这里只报登记状态）。 */
export function describeMediaProtocol(scheme: string): { scheme: string; handled: boolean; isPackaged: boolean } {
  return {
    scheme,
    handled: protocol.isProtocolHandled(scheme),
    isPackaged: app.isPackaged
  }
}

/** 主进程侧自取一份媒体字节（和渲染层走同一条协议路径 —— 自检用，证明"取文件"这条链真的通）。 */
export async function fetchMediaThroughProtocol(url: string): Promise<{ status: number; bytes: number; type: string }> {
  const response = await net.fetch(url)
  const body = await response.arrayBuffer()
  return { status: response.status, bytes: body.byteLength, type: response.headers.get('content-type') ?? '' }
}
