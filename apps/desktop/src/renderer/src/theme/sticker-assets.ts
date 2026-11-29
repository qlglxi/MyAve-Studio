/// <reference types="vite/client" />

/**
 * 内置表情包图片（P4-T08 的真图版）。
 *
 * 为什么走 Vite 的 `import.meta.glob` 而不是主进程协议：
 *   - 贴图是纯静态资源，不需要读盘、不需要 IPC，打包后跟着 renderer 一起走；
 *   - CSP 里 `img-src 'self'` 已经允许同源资源，不用再开新协议；
 *   - 文件名就是贴图 id（`sticker-<slug>-<name>.png`），查表即可，不需要额外映射表。
 *
 * 约定：**文件名 = `sticker-<StickerItem.id>.png`**。加新图把文件按这个规则丢进 assets/stickers/ 即可。
 * 找不到图时返回 undefined，StickerBubble 会退回色块 + 文字的占位，不会白屏。
 */
const modules = import.meta.glob('../assets/stickers/*.png', {
  eager: true,
  query: '?url',
  import: 'default'
}) as Record<string, string>

const byId: Record<string, string> = {}
for (const [path, url] of Object.entries(modules)) {
  const file = path.split('/').pop() ?? ''
  // 文件名是 `sticker-<id>.png`（生成脚本按前缀命名），转回贴图 id 时去掉前缀
  const id = file.replace(/^sticker-/i, '').replace(/\.png$/i, '')
  byId[id] = url
}

/** 贴图 id 对应的图片 URL；没有就 undefined */
export function stickerAssetUrl(id: string): string | undefined {
  return byId[id]
}

/** 有没有真图（给选择器决定要不要显示文字标签用） */
export function hasStickerAsset(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(byId, id)
}