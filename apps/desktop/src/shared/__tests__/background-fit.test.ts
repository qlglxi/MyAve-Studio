/**
 * 背景图"等比缩放不裁切"的算术自检（P2-T06 step 1）
 *
 * 任务书 step 1 的 assert 是「放一张极端比例图，显示不变形」。
 * "不变形"这句话在代码里只有一种可验证的含义：**两个方向用的是同一个缩放系数**。
 * 所以下面每条断言都盯着三件事：
 *   1. 由结果反推的形状 == 原始形状（只允许像素取整带来的 ±1px 误差）；
 *   2. 结果一定落在框内（永远不超出，也就是不裁切）；
 *   3. 贴边的那一边刚好用满框（不是"随便缩到一个很小的安全值"）。
 *
 * 第二组专门盯"极端比例"：太长 / 太宽的图在真实窗口里最容易变成一条缝，
 * 所以这里把"系数必须还是那一个"钉死 —— 一旦实现改成"两个方向各自拉伸到框大小"，
 * 1x20000 那张就会变成 1x600（20 倍变形），下面第 4 条会当场红。
 *
 * 2026-10-13：被测模块从 `main/backgrounds/display.ts` 挪到了 `shared/background-fit.ts`
 * （渲染层的预览框也要用同一份算术，见 ThemeView 的背景图区），测试跟着挪过来。
 * 挪过来之后 `tsconfig.web.json` 会顺手把 shared 下的测试目录也编译进去（它 include 了 src/shared），
 * 而那份配置刻意不引 node 类型 —— 所以给 web 那份加了 exclude；本文件由 tsconfig.node.json 类型检查
 * （测试本来就跑在普通 node 里：node:test + node:assert）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fitWithinBox, type FitResult, type PixelBox } from '../background-fit'

/** 窄化：算得出来才算通过（这些用例本来就都该算得出来）。 */
function mustFit(natural: PixelBox, box: PixelBox): FitResult {
  const fit = fitWithinBox(natural, box)
  assert.notEqual(fit, null, `本该算得出来：${JSON.stringify(natural)} 放进 ${JSON.stringify(box)}`)
  return fit as FitResult
}

/**
 * 断言"没变形"的硬标准：在**像素取整**的范围内，结果的宽高比必须与原始宽高比一致。
 *
 * 为什么不是"比值相等"：像素没有小数。1x20000 的图缩到 600 高时，宽度理论值是 0.03px，
 * 只能落到 1px —— 这时候比值天然对不上，但那是**取整**，不是拉伸。
 * 所以判法是：把结果的整数尺寸换回另一个方向，看理论值离实际值是否在 ±1px 内
 * （1px 是取整能做到的最好水平，也正是"没有变形"在整数像素世界里的准确含义）。
 */
function assertNotDistorted(fit: FitResult, natural: PixelBox): void {
  const expectedHeight = (fit.width * natural.height) / natural.width
  const expectedWidth = (fit.height * natural.width) / natural.height
  const heightError = Math.abs(expectedHeight - fit.height)
  const widthError = Math.abs(expectedWidth - fit.width)
  assert.ok(
    heightError <= 1 || widthError <= 1,
    `形状变了（不只是取整误差）：结果 ${fit.width}x${fit.height} / 原始 ${natural.width}x${natural.height}` +
      `（由宽推高的误差 ${heightError.toFixed(2)}px，由高推宽的误差 ${widthError.toFixed(2)}px）`
  )
}

test('普通 16:9 图放进 800x600 的框：等比、贴边、不超出', () => {
  const natural = { width: 1920, height: 1080 }
  const fit = mustFit(natural, { width: 800, height: 600 })
  assert.equal(fit.width, 800)
  assert.equal(fit.height, 450)
  assert.equal(fit.scale, 800 / 1920)
  assertNotDistorted(fit, natural)
  assert.ok(fit.width <= 800 && fit.height <= 600)
})

test('竖图放进宽框：按高度贴边，宽度按同一系数缩', () => {
  const natural = { width: 1080, height: 1920 }
  const fit = mustFit(natural, { width: 800, height: 600 })
  assert.equal(fit.height, 600)
  assert.equal(fit.width, 338) // 1080 * (600/1920) = 337.5 → 取整
  assert.equal(fit.scale, 600 / 1920)
  assertNotDistorted(fit, natural)
})

test('正方形图：按短边贴边', () => {
  const fit = mustFit({ width: 1000, height: 1000 }, { width: 800, height: 600 })
  assert.equal(fit.width, 600)
  assert.equal(fit.height, 600)
})

test('极端长的图（1x20000）：按比例缩到 1x30 的量级，不是被拉成 1x600 的方块', () => {
  const natural = { width: 1, height: 20000 }
  const fit = mustFit(natural, { width: 800, height: 600 })
  assert.ok(fit.width >= 1, '宽度算成 0 就等于图没了')
  assert.ok(fit.height <= 600, '高度必须留在框内')
  // 关键：系数必须是 0.03（=600/20000），高度跟着系数落到 600，宽度落到像素下限 1。
  // 如果实现是"两个方向各自拉伸到框"，这里会得到 1x600 —— 那就是 20 倍变形，必须被钉出来。
  assert.equal(fit.scale, 600 / 20000)
  assertNotDistorted(fit, natural)
})

test('极端宽的图（20000x1）同理，且高度不为 0', () => {
  const natural = { width: 20000, height: 1 }
  const fit = mustFit(natural, { width: 800, height: 600 })
  assert.equal(fit.width, 800)
  assert.ok(fit.height >= 1, '高度算成 0 就等于图没了')
  assert.ok(fit.height <= 600)
  assert.equal(fit.scale, 800 / 20000)
  assertNotDistorted(fit, natural)
})

test('框比图大时：不放大（保持原始像素，避免糊）', () => {
  assert.deepEqual(mustFit({ width: 320, height: 240 }, { width: 800, height: 600 }), {
    width: 320,
    height: 240,
    scale: 1
  })
})

test('框跟图一样大时 scale = 1；非法输入返回 null（不猜、不兜底）', () => {
  assert.deepEqual(fitWithinBox({ width: 800, height: 600 }, { width: 800, height: 600 }), {
    width: 800,
    height: 600,
    scale: 1
  })
  const bad: Array<[PixelBox, PixelBox]> = [
    [{ width: 0, height: 100 }, { width: 800, height: 600 }],
    [{ width: 100, height: 0 }, { width: 800, height: 600 }],
    [{ width: -5, height: 100 }, { width: 800, height: 600 }],
    [{ width: 100.5, height: 100 }, { width: 800, height: 600 }],
    [{ width: Number.NaN, height: 100 }, { width: 800, height: 600 }],
    [{ width: 100, height: 100 }, { width: 0, height: 600 }],
    [{ width: 100, height: 100 }, { width: 800, height: -1 }]
  ]
  for (const [natural, box] of bad) {
    assert.equal(fitWithinBox(natural, box), null, `必须拒绝：${JSON.stringify([natural, box])}`)
  }
})
