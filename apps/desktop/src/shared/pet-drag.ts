/**
 * 桌宠拖拽与贴边的纯逻辑（DP-05）
 *
 * 拖拽本身走主进程 `setPosition`（不用 CSS 位移）：渲染层只把鼠标的**屏幕坐标**报上来，
 * 主进程按"按下时的差值"算新位置。这里只放两件可以做纯函数的事：
 *   1. `computeDragPosition`：按下点 + 当前点 + 按下时的窗口位置 → 新窗口位置；
 *   2. `snapPosition`：松手后贴边（默认留 12px 吸附距离）。
 *
 * 为什么把"贴边"写成纯函数：贴边规则最容易出现"差 1 像素 / 越界 / 多屏算错"这类问题，
 * 而这些都能靠单元自检穷举，不需要真的拖一遍。
 */

/** 吸附距离：离屏幕边缘小于这个数就贴上去（DP-05 写死 12px） */
export const SNAP_THRESHOLD = 12

/** 矩形（与 Electron 的 Bounds 同形） */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * 拖拽中的新位置：按下时窗口在 (startWinX, startWinY)，按下点屏幕坐标 (startX, startY)，
 * 当前点 (currentX, currentY) → 新窗口位置。
 * 结果**夹在 workArea 内**（拖不出屏幕），但不做贴边（贴边只在松手时做）。
 */
export function computeDragPosition(options: {
  windowStart: { x: number; y: number }
  pointerStart: { x: number; y: number }
  pointerNow: { x: number; y: number }
  workArea: Rect
  windowSize: { width: number; height: number }
}): { x: number; y: number } {
  const dx = Math.round(options.pointerNow.x - options.pointerStart.x)
  const dy = Math.round(options.pointerNow.y - options.pointerStart.y)
  const rawX = options.windowStart.x + dx
  const rawY = options.windowStart.y + dy
  const maxX = options.workArea.x + options.workArea.width - options.windowSize.width
  const maxY = options.workArea.y + options.workArea.height - options.windowSize.height
  return {
    x: Math.max(options.workArea.x, Math.min(rawX, maxX)),
    y: Math.max(options.workArea.y, Math.min(rawY, maxY))
  }
}

/**
 * 松手后的贴边：离左/右/上/下边缘在 `threshold` 像素内就吸过去。
 * 四边都判定，取**最近**的那一边（避免左下角两边都命中时乱跳）。
 */
export function snapPosition(options: {
  position: { x: number; y: number }
  size: { width: number; height: number }
  workArea: Rect
  threshold?: number
}): { x: number; y: number; snappedTo: 'left' | 'right' | 'top' | 'bottom' | null } {
  const threshold = options.threshold ?? SNAP_THRESHOLD
  const { x, y } = options.position
  const { width, height } = options.size
  const area = options.workArea

  const distances = {
    left: Math.abs(x - area.x),
    right: Math.abs(x + width - (area.x + area.width)),
    top: Math.abs(y - area.y),
    bottom: Math.abs(y + height - (area.y + area.height))
  } as const

  type Side = keyof typeof distances
  let best: Side | null = null
  for (const side of ['left', 'right', 'top', 'bottom'] as Side[]) {
    if (distances[side] > threshold) continue
    if (best === null || distances[side] < distances[best]) best = side
  }

  if (best === null) return { x, y, snappedTo: null }

  const next = { x, y }
  if (best === 'left') next.x = area.x
  if (best === 'right') next.x = area.x + area.width - width
  if (best === 'top') next.y = area.y
  if (best === 'bottom') next.y = area.y + area.height - height
  return { ...next, snappedTo: best }
}
