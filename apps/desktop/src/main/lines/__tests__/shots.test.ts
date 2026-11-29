import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  buildShotUrl,
  countFrameFiles,
  createShotService,
  findFrameBase,
  normalizeShotRelative,
  parseShotUrl,
  resolveShotFile
} from '../shots'

/**
 * 帧图目录（P3-T03）· 纯逻辑自检。
 *
 * 钉住四件事：
 *   · 库里的 shot 字段只允许"相对路径 + 图片扩展名"，绝对路径 / `..` 一律拒；
 *   · 协议地址只认 `myave-shot://frame/<相对路径>`，穿越编码解不开白名单；
 *   · 帧图目录 = `out`（里面有 shots）或 `shots` 本身，别的地方不认；
 *   · 服务层的 resolve/handle 对"没配目录 / 文件没了 / 路径非法"分别给原因，不吞不崩。
 */

const TINY_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xd9])

function makeRoot(): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'myave-shots-'))
  mkdirSync(join(root, 'shots', 'S01E01'), { recursive: true })
  writeFileSync(join(root, 'shots', 'S01E01', 'S01E01-00001000-000.jpg'), TINY_JPG)
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('normalizeShotRelative：相对路径照收，反斜杠归一成 /', () => {
  assert.equal(normalizeShotRelative('shots\\S02E01\\a-00001000-000.jpg'), 'shots/S02E01/a-00001000-000.jpg')
  assert.equal(normalizeShotRelative('shots/S02E01/a.png'), 'shots/S02E01/a.png')
  assert.equal(normalizeShotRelative('./shots/S02E01/a.webp'), 'shots/S02E01/a.webp')
  assert.equal(normalizeShotRelative('a.jpeg'), 'a.jpeg')
})

test('normalizeShotRelative：绝对路径 / 盘符 / 穿越 / NUL / 非图片 一律 null', () => {
  assert.equal(normalizeShotRelative('/etc/passwd.jpg'), null)
  assert.equal(normalizeShotRelative('\\windows\\a.jpg'), null)
  assert.equal(normalizeShotRelative('C:\\db\\myave.jpg'), null)
  assert.equal(normalizeShotRelative('../..\\db\\myave.db'), null)
  assert.equal(normalizeShotRelative('shots/../../db/myave.db'), null)
  assert.equal(normalizeShotRelative('shots/a\u0000.jpg'), null)
  assert.equal(normalizeShotRelative('shots/readme.txt'), null)
  assert.equal(normalizeShotRelative(''), null)
  assert.equal(normalizeShotRelative(null), null)
  assert.equal(normalizeShotRelative(42), null)
})

test('协议地址：拼出来能解回去，穿编码骗不过白名单', () => {
  const relative = 'shots/S01E01/S01E01-00001000-000.jpg'
  const url = buildShotUrl(relative)
  assert.equal(url, `myave-shot://frame/${encodeURIComponent(relative)}`)
  assert.equal(parseShotUrl(url), relative)

  assert.equal(parseShotUrl('myave-shot://frame/..%2F..%2Fdb%2Fmyave.db'), null)
  assert.equal(parseShotUrl('myave-shot://frame/%2Fetc%2Fpasswd.jpg'), null)
  assert.equal(parseShotUrl('myave-shot://other/shots/a.jpg'), null)
  assert.equal(parseShotUrl('myave-bg://frame/shots/a.jpg'), null)
  assert.equal(parseShotUrl('myave-shot://frame/shots/a.txt'), null)
  assert.equal(parseShotUrl('myave-shot://frame/%ZZ'), null)
})

test('findFrameBase：认 out（有 shots）与 shots 本身，别的不认', () => {
  const { root, cleanup } = makeRoot()
  try {
    assert.equal(findFrameBase(root), join(root, 'shots'))
    assert.equal(findFrameBase(join(root, 'shots')), join(root, 'shots'))
    assert.equal(findFrameBase(join(root, 'shots', 'S01E01')), null)
    assert.equal(findFrameBase(null), null)
    assert.equal(findFrameBase(join(root, '不存在')), null)
  } finally {
    cleanup()
  }
})

test('resolveShotFile：只认帧图目录里的真文件，带 shots/ 前缀也认', () => {
  const { root, cleanup } = makeRoot()
  try {
    const base = join(root, 'shots')
    const file = resolveShotFile(base, 'shots/S01E01/S01E01-00001000-000.jpg')
    assert.equal(file, join(base, 'S01E01', 'S01E01-00001000-000.jpg'))
    assert.ok(resolveShotFile(base, 'S01E01/S01E01-00001000-000.jpg'))
    assert.equal(resolveShotFile(base, 'S01E01/没有这张.jpg'), null)
    assert.equal(resolveShotFile(base, '../../db/myave.db'), null)
    assert.equal(resolveShotFile(null, 'S01E01/a.jpg'), null)
  } finally {
    cleanup()
  }
})

test('countFrameFiles：只数图片，到上限就停', () => {
  const { root, cleanup } = makeRoot()
  try {
    const base = join(root, 'shots')
    writeFileSync(join(base, 'S01E01', 'b.png'), TINY_JPG)
    writeFileSync(join(base, 'S01E01', 'note.txt'), 'no')
    assert.deepEqual(countFrameFiles(base, 10), { count: 2, capped: false })
    assert.deepEqual(countFrameFiles(base, 1), { count: 1, capped: true })
  } finally {
    cleanup()
  }
})

test('服务：目录就绪时报张数，取图给真字节与正确 content-type', () => {
  const { root, cleanup } = makeRoot()
  try {
    const service = createShotService({ rootDir: () => root })
    const state = service.state()
    assert.equal(state.framesReady, true)
    assert.equal(state.frameCount, 1)
    assert.match(state.notice, /1 张/)

    const resolved = service.resolve('shots/S01E01/S01E01-00001000-000.jpg')
    assert.ok('url' in resolved && resolved.url)
    const hit = service.handle(resolved.url as string)
    assert.ok(hit)
    assert.equal(hit?.contentType, 'image/jpeg')
    assert.deepEqual(hit?.body, TINY_JPG)
  } finally {
    cleanup()
  }
})

test('服务：没配目录 / 没抽帧 / 路径非法 / 文件没了，四种原因分得清', () => {
  const { root, cleanup } = makeRoot()
  try {
    const none = createShotService({ rootDir: () => null })
    assert.equal(none.state().framesReady, false)
    assert.match(none.state().notice, /还没选帧图目录/)
    assert.deepEqual(none.resolve('shots/a.jpg'), { url: null, reason: 'not-configured' })

    const service = createShotService({ rootDir: () => root })
    assert.deepEqual(service.resolve(null), { url: null, reason: 'no-shot-field' })
    assert.deepEqual(service.resolve('../secret.jpg'), { url: null, reason: 'bad-path' })
    assert.deepEqual(service.resolve('shots/S01E01/没有.jpg'), { url: null, reason: 'file-missing' })
  } finally {
    cleanup()
  }
})

test('服务：目录状态缓存 5 秒；换目录 invalidate 后立刻重扫', () => {
  const { root, cleanup } = makeRoot()
  try {
    let ticks = 0
    const service = createShotService({ rootDir: () => root, now: () => ticks })
    assert.equal(service.state().frameCount, 1)

    // 磁盘上再加一张：缓存期内不该变（证明真的在缓存）
    writeFileSync(join(root, 'shots', 'S01E01', 'c.jpg'), TINY_JPG)
    ticks += 1000
    assert.equal(service.state().frameCount, 1)

    // 过了 5 秒再问：重扫，看到 2 张
    ticks += 5000
    assert.equal(service.state().frameCount, 2)

    // invalidate 之后立刻重扫
    writeFileSync(join(root, 'shots', 'S01E01', 'd.jpg'), TINY_JPG)
    service.invalidate()
    assert.equal(service.state().frameCount, 3)
  } finally {
    cleanup()
  }
})

test('服务：协议取字节前先过白名单（穿越地址 404）', () => {
  const { root, cleanup } = makeRoot()
  try {
    const service = createShotService({ rootDir: () => root })
    assert.equal(service.handle('myave-shot://frame/..%2F..%2Fdb%2Fmyave.db'), null)
    assert.equal(service.handle('myave-shot://frame/..%2F..%2Fetc%2Fpasswd.jpg'), null)
    assert.equal(service.handle('myave-shot://frame/%2Fetc%2Fpasswd.jpg'), null)
    assert.equal(service.handle('myave-bg://frame/shots/S01E01/a.jpg'), null)
  } finally {
    cleanup()
  }
})