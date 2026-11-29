/**
 * 角色头像素材（P6-T02 素材注入 · 2026-11-19）
 *
 * 十张头像由主人自己选定，放在本目录下、文件名就是库里的 `slug`（anon.png / sakiko.png …）。
 * 这里用 Vite 的 `import.meta.glob` 把它们登记成**打包后的真实 URL**：
 *   · 打包版渲染层是 `file://out/renderer/index.html`，`file://` 读盘被 webSecurity 挡着，
 *     但**被 Vite 收进 bundle 的静态资源**会生成同级文件 + 相对 URL，`<img src>` 能正常加载；
 *   · 所以渲染层只认 slug，永远不拼磁盘路径 —— 图缺了就是缺了，退回首字母占位。
 *
 * 与库里的 `characters.avatar` 列的关系：那一列记的是素材相对路径（给人看的账），
 * 界面取图走这里（给构建器看的账）；两边都指向同一张图，但谁都不猜对方。
 */

const FILES = import.meta.glob('./*.png', {
  eager: true,
  query: '?url',
  import: 'default'
}) as Record<string, string>

/** slug → 打包后的头像 URL（没有的就是没图） */
export const CHARACTER_AVATARS: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(
    Object.entries(FILES).map(([file, url]) => [file.replace(/^\.\//, '').replace(/\.png$/, ''), url])
  )
)

/** 取一张头像；slug 为空或没这张图就返回 null（调用方退回首字母占位） */
export function characterAvatar(slug: string | null | undefined): string | null {
  if (!slug) return null
  return CHARACTER_AVATARS[slug] ?? null
}
