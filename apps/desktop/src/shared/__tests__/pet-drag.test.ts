import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SNAP_THRESHOLD, computeDragPosition, snapPosition } from '../pet-drag'

/**
 * 桌宠拖拽与贴边的纯逻辑（DP-05）。
 *
 * 拖拽位置由主进程 setPosition 算，这里测的是"算得对不对"：
 *   · 位移跟手（含四舍五入）；
 *   · 不许拖出工作区；
 *   · 松手贴边：12px 内吸附，取最近的一边，超出阈值不动。
 */

const workArea = { x: 0, y: 0, width: 1920, height: 1040 }
const size = { width: 320, height: 480 }

test('拖拽：鼠标移动多少，窗口就移动多少', () => {
  const next = computeDragPosition({
    windowStart: { x: 800, y: 400 },
    pointerStart: { x: 1000, y: 500 },
    pointerNow: { x: 1120, y: 560 },
    workArea,
    windowSize: size
  })
  assert.deepEqual(next, { x: 920, y: 460 })
})

test('拖拽：不许拖出工作区（左上、右下都夹住）', () => {
  const leftTop = computeDragPosition({
    windowStart: { x: 10, y: 10 },
    pointerStart: { x: 500, y: 500 },
    pointerNow: { x: 100, y: 200 },
    workArea,
    windowSize: size
  })
  assert.deepEqual(leftTop, { x: 0, y: 0 })

  const rightBottom = computeDragPosition({
    windowStart: { x: 1500, y: 500 },
    pointerStart: { x: 500, y: 500 },
    pointerNow: { x: 5000, y: 5000 },
    workArea,
    windowSize: size
  })
  assert.deepEqual(rightBottom, { x: 1920 - 320, y: 1040 - 480 })
})

test('贴边：离左边 8px → 吸到 0；离右边 5px → 吸到最右', () => {
  const left = snapPosition({ position: { x: 8, y: 300 }, size, workArea })
  assert.equal(left.x, 0)
  assert.equal(left.snappedTo, 'left')

  const right = snapPosition({ position: { x: 1920 - 320 - 5, y: 300 }, size, workArea })
  assert.equal(right.x, 1920 - 320)
  assert.equal(right.snappedTo, 'right')
})

test('贴边：中间不动（超出 12px 阈值）', () => {
  const middle = snapPosition({ position: { x: 700, y: 300 }, size, workArea })
  assert.deepEqual(middle, { x: 700, y: 300, snappedTo: null })
  assert.equal(SNAP_THRESHOLD, 12)
})

test('贴边：四边都认，取最近的一边（左下角同时接近左边与下边时不会乱跳）', () => {
  const bottomLeft = snapPosition({ position: { x: 6, y: 1040 - 480 - 3 }, size, workArea })
  assert.equal(bottomLeft.snappedTo, 'bottom', '下边更近，就贴下边')
  assert.equal(bottomLeft.y, 1040 - 480)

  // 右上角：离右边 2px、离上边 4px —— 右边更近，所以贴右边而不是上边
  const topRight = snapPosition({ position: { x: 1920 - 320 - 2, y: 4 }, size, workArea })
  assert.equal(topRight.snappedTo, 'right')
  assert.equal(topRight.x, 1920 - 320)
  assert.equal(topRight.y, 4, '没被选中的边不许动')
})
