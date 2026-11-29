/// <reference types="vite/client" />

/*
 * 渲染层全局类型声明（P2-T01）。
 *
 * 注意：本文件【不能】有顶层 import / export，否则会变成模块，
 * 里面的 `declare module '*.vue'` 会被当成「模块增强」而报错。
 * 所以这里一律用 import(...) 行内写法。
 */

declare module '*.vue' {
  const component: import('vue').DefineComponent<{}, {}, any>
  export default component
}

declare interface Window {
  /**
   * 由 preload 通过 contextBridge 暴露，渲染层唯一的数据入口。
   * 只能调 MyaveApi 里的白名单方法；没有 SQL 透传、没有文件系统接口、没有密钥明文。
   */
  readonly myave: import('@shared/types').MyaveApi
}
