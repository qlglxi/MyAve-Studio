/**
 * 背景图 · 等比缩放算术（P2-T06 step 1）
 *
 * 为什么放在 shared 而不是 main：这段是**纯算术**（不 import electron、不碰 fs），
 * 而它有两个地方要用 —— 主进程侧的自检，以及渲染层的预览框（框要跟着图走）。
 * 放 shared 才能两边引用同一份实现：规则只有一处，不可能两边算法不一致。
 *
 * 任务书 step 1 的原文是「支持 png / jpg / webp 导入，超长超宽等比缩放不裁切」，
 * 红线又写着「不要裁切图片」。这两条合起来把做法钉死了：
 *
 *   ❌ `background-size: cover` —— 它是"等比"的，但它**会裁掉**放不下的部分（极端比例下甚至只露一条缝）；
 *   ❌ 固定 16:9 的框 + `object-fit: fill` —— 那是拉变形；
 *   ❌ 固定框 + `contain` —— 不留白就不会裁，但框里会空出一圈，等于"框是 16:9、图是别的形状"。
 *
 *   ✅ 本文件的算法：**框跟着图走**。先按"两个方向同一个系数"算出这张图能有多大，
 *      再把这个尺寸交给渲染层当显示区尺寸 —— 框本身就是图的比例，于是既不用裁也没有多余空白。
 */

/** 原始尺寸或容器尺寸（像素，正整数）。 */
export interface PixelBox {
  width: number
  height: number
}

/** 等比缩放结果。 */
export interface FitResult extends PixelBox {
  /** 实际用到的缩放系数（<= 1，即不放大） */
  scale: number
}

/**
 * 把 `natural` 等比缩放到 `box` 之内（**只缩不放**），返回缩放后的整数尺寸。
 *
 * 规则：
 *   1. 取 `min(1, box.w / natural.w, box.h / natural.h)` —— 两个方向同一个系数，
 *      所以形状永远不变；
 *   2. 系数上限 1：图比框小就保持原始像素（放大只会糊，没有意义）；
 *   3. 取整后两个方向都至少 1 像素。**这一条是极端比例的代价**：1x20000 的图放进 600 高的框，
 *      系数是 0.03，宽度算出来是 0.03px —— 像素没有小数，只能落到 1px。
 *      也就是说这种图在框里是"一条线"，但它是**按比例缩到极限**的线，不是被拉伸的块，
 *      更不是被裁掉的一截（裁切 / 拉伸都在任务书红线里）；
 *   4. 任何非法输入（0 / 负数 / 小数 / NaN / 非对象）返回 **null**：
 *      算不出来就如实说算不出来，不许兜一个"看起来差不多"的尺寸（那是变形与裁切的源头）。
 */
export function fitWithinBox(natural: PixelBox, box: PixelBox): FitResult | null {
  if (!isPositiveInt(natural?.width) || !isPositiveInt(natural?.height)) return null
  if (!isPositiveInt(box?.width) || !isPositiveInt(box?.height)) return null

  const scale = Math.min(1, box.width / natural.width, box.height / natural.height)
  const width = Math.max(1, Math.round(natural.width * scale))
  const height = Math.max(1, Math.round(natural.height * scale))
  return { width, height, scale }
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}
