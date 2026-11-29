/**
 * 桌宠立绘素材（P6-T02 素材注入 · 2026-11-19）
 *
 * 十张立绘由主人自己选定，抠掉背景存成透明 PNG，文件名就是库里 `slug`。
 * 和 `assets/characters` 同一套思路：Vite 收进 bundle，渲染层只认 slug、不拼磁盘路径。
 *
 * 桌宠当前只出场两只（PET_CHARACTERS = anon / sakiko），但这里备齐十张 ——
 * 主人在设置页换角色时不用重新构建素材表。
 */

const FILES = import.meta.glob('./*.png', {
  eager: true,
  query: '?url',
  import: 'default'
}) as Record<string, string>

/** slug → 打包后的立绘 URL */
export const PET_FIGURES: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(
    Object.entries(FILES).map(([file, url]) => [file.replace(/^\.\//, '').replace(/\.png$/, ''), url])
  )
)

/** 取一张立绘；没有就返回 null（调用方退回占位说明） */
export function petFigure(slug: string | null | undefined): string | null {
  if (!slug) return null
  return PET_FIGURES[slug] ?? null
}

/**
 * 眨眼帧（Q 版 idle / blink 两帧）：命名 `<slug>-blink.png`，和立绘同一目录。
 * 缺帧就返回 null，桌宠照常显示静帧。
 */
export function petBlinkFrame(slug: string | null | undefined): string | null {
  if (!slug) return null
  return PET_FIGURES[slug + '-blink'] ?? null
}
