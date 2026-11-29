import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { OUTPUT_SCHEME, createOutputStore, isAllowedOutputRef, outputUrl } from '../outputs'

/**
 * 出图结果仓库（P5-T03）。
 *
 * 钉住三件：
 *   · 只收**按字节认得出**的图片（改后缀的垃圾不许进）；
 *   · 内容寻址：同一张图存两次只有一个文件；
 *   · 协议地址形状 + 目录白名单：`../` 之类一律 null（渲染层读不到盘上别的东西）。
 */

/** 1×1 PNG（真字节，不是改后缀的文本） */
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

function makeStore() {
  const directory = mkdtempSync(join(tmpdir(), 'myave-output-'))
  return { store: createOutputStore(directory), directory, cleanup: () => rmSync(directory, { recursive: true, force: true }) }
}

test('真 PNG：能存，回内容哈希地址，尺寸从字节解出来', () => {
  const { store, cleanup } = makeStore()
  try {
    const saved = store.save(TINY_PNG, 'ComfyUI_0001.png')
    assert.equal(saved.ok, true)
    assert.ok(saved.image)
    assert.match(saved.image.url, new RegExp(`^${OUTPUT_SCHEME}://image/[0-9a-f]{64}\\.png$`))
    assert.equal(saved.image.name, 'ComfyUI_0001.png')
    assert.equal(saved.image.width, 1)
    assert.equal(saved.image.height, 1)
    assert.equal(store.list().length, 1)
  } finally {
    cleanup()
  }
})

test('同一张图存两次：只有一个文件，地址相同（内容寻址）', () => {
  const { store, directory, cleanup } = makeStore()
  try {
    const first = store.save(TINY_PNG, 'a.png')
    const second = store.save(TINY_PNG, 'b.png')
    assert.equal(first.ok, true)
    assert.equal(second.ok, true)
    assert.equal(first.image?.url, second.image?.url)
    assert.equal(store.list().length, 1)
    assert.ok(directory.length > 0)
  } finally {
    cleanup()
  }
})

test('不是图片的字节一律拒（改后缀也没用），并说明原因', () => {
  const { store, cleanup } = makeStore()
  try {
    const text = store.save(Buffer.from('这不是图，只是一段文本，长度够长但不满足任何图片魔数'), 'fake.png')
    assert.equal(text.ok, false)
    assert.match(text.reason ?? '', /不是能识别的图片/)

    const empty = store.save(Buffer.alloc(0), 'empty.png')
    assert.equal(empty.ok, false)
    assert.equal(store.list().length, 0, '被拒的一个都不许落盘')
  } finally {
    cleanup()
  }
})

test('协议处理器：合法地址能取回同样字节；穿越 / 换 scheme / 换 host / 不存在一律 null', () => {
  const { store, cleanup } = makeStore()
  try {
    const saved = store.save(TINY_PNG, 'ok.png')
    assert.ok(saved.image)
    const url = saved.image.url

    const hit = store.handler(url)
    assert.ok(hit)
    assert.equal(hit.contentType, 'image/png')
    assert.deepEqual(hit.body, TINY_PNG)

    assert.equal(store.handler(`${OUTPUT_SCHEME}://image/..%2F..%2Fdb%2Fmyave.db`), null, '穿越要拒')
    assert.equal(store.handler(`myave-bg://image/${'a'.repeat(64)}.png`), null, '换 scheme 要拒')
    assert.equal(store.handler(`${OUTPUT_SCHEME}://other/${'a'.repeat(64)}.png`), null, '换 host 要拒')
    assert.equal(store.handler(`${OUTPUT_SCHEME}://image/${'a'.repeat(64)}.png`), null, '不存在的要拒')
    assert.equal(store.handler(`${OUTPUT_SCHEME}://image/`), null, '空标识要拒')
  } finally {
    cleanup()
  }
})

test('标识白名单只认内容哈希 + png/jpg/webp；地址生成会编码', () => {
  assert.equal(isAllowedOutputRef(`${'0'.repeat(64)}.png`), true)
  assert.equal(isAllowedOutputRef(`${'0'.repeat(64)}.jpg`), true)
  assert.equal(isAllowedOutputRef(`${'0'.repeat(64)}.webp`), true)
  assert.equal(isAllowedOutputRef(`${'0'.repeat(64)}.exe`), false)
  assert.equal(isAllowedOutputRef('ComfyUI_0001.png'), false, '原始文件名不算标识')
  assert.equal(outputUrl('abc.png'), `${OUTPUT_SCHEME}://image/abc.png`)
})
