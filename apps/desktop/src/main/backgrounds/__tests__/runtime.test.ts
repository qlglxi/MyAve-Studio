/**
 * 背景图运行时自检（P2-T06 · 主进程侧的全部逻辑）
 *
 * 为什么这个能进 `npm test`：`backgrounds/runtime.ts` **刻意不 import electron**
 * （协议注册是注入进来的 `registerProtocol`），它的输入只有 db + 两个目录字符串，
 * 所以在普通 node 里能把每条分支都跑一遍 —— 不受 better-sqlite3 那个 Electron ABI 的牵连。
 *
 * 库里那一层用**假 db**（只有 settings 表那两条 SQL）：本文件要验的是"运行时的行为",
 * 不是 SQLite 本身（真库 + 真协议那一段走 electron 探针 scripts/backgrounds-probe.cjs）。
 *
 * 造样例图的手法和 `image.test.ts` 一样（真结构：PNG 带 CRC32、JPEG 走真 SOF0 段、WebP 真 RIFF），
 * 因为运行时靠解头部拿宽高 —— 假头骗不过去。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Database } from 'better-sqlite3'
import { createBackgroundRuntime, parseProtocolUrl, type ProtocolRequestHandler } from '../runtime'
import { BACKGROUND_PROTOCOL } from '../../../shared/backgrounds'

// ---------------------------------------------------------------------------
// 造三种格式的最小合法图
// ---------------------------------------------------------------------------

const CRC_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function makePng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const body = Buffer.concat([Buffer.from('IHDR', 'ascii'), ihdr])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(ihdr.length, 0)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    length,
    body,
    crc
  ])
}

function makeJpeg(width: number, height: number): Buffer {
  const sof = Buffer.alloc(2 + 6 + 3)
  sof.writeUInt16BE(sof.length, 0)
  sof[2] = 8
  sof.writeUInt16BE(height, 3)
  sof.writeUInt16BE(width, 5)
  sof[7] = 3
  sof[8] = 1
  sof[9] = 0x11
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xe0, 0x00, 0x10]),
    Buffer.from('JFIF\0', 'ascii'),
    Buffer.from([0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]),
    Buffer.from([0xff, 0xc0]),
    sof,
    Buffer.from([0xff, 0xd9])
  ])
}

function makeWebp(width: number, height: number): Buffer {
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)
  const chunk = Buffer.alloc(8 + 5)
  chunk.write('VP8L', 0, 'ascii')
  chunk.writeUInt32LE(5, 4)
  chunk[8] = 0x2f
  chunk.writeUInt32LE(bits >>> 0, 9)
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), chunk])
  const riff = Buffer.alloc(8)
  riff.write('RIFF', 0, 'ascii')
  riff.writeUInt32LE(body.length, 4)
  return Buffer.concat([riff, body])
}

// ---------------------------------------------------------------------------
// 假库：只实现 data/background.ts 用到的那两条 SQL
// ---------------------------------------------------------------------------

interface FakeDb {
  db: Database
  rows: Map<string, string>
}

function fakeDb(initial: Record<string, string> = {}): FakeDb {
  const rows = new Map<string, string>(Object.entries(initial))
  const fake = {
    prepare(sql: string) {
      if (/select\s+value\s+from\s+settings/i.test(sql)) {
        return { get: (key: string) => (rows.has(key) ? { value: rows.get(key) as string } : undefined) }
      }
      if (/insert\s+into\s+settings/i.test(sql)) {
        return {
          run: (key: string, value: string) => {
            rows.set(key, value)
            return { changes: 1 }
          }
        }
      }
      throw new Error('自检用的假库不认识这条 SQL：' + sql)
    }
  }
  return { db: fake as unknown as Database, rows }
}

/** 一套隔离的目录（内置图位目录 + 导入目录），用完删掉。 */
function makeDirs(): { root: string; builtin: string; storage: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'myave-bg-'))
  const builtin = join(root, 'assets-theme')
  const storage = join(root, 'userData-backgrounds')
  mkdirSync(builtin, { recursive: true })
  return {
    root,
    builtin,
    storage,
    cleanup: () => rmSync(root, { recursive: true, force: true })
  }
}

interface Harness {
  runtime: ReturnType<typeof createBackgroundRuntime>
  handler: () => ProtocolRequestHandler
  db: FakeDb
  dirs: ReturnType<typeof makeDirs>
}

/** 起一个运行时（可指定已有库行与目录，用来模拟"重启"）。 */
function makeRuntime(options: { rows?: Record<string, string>; dirs?: ReturnType<typeof makeDirs> } = {}): Harness {
  const dirs = options.dirs ?? makeDirs()
  const db = fakeDb(options.rows ?? {})
  let handler: ProtocolRequestHandler | null = null
  const runtime = createBackgroundRuntime({
    db: db.db,
    registerProtocol: (_scheme, h) => {
      handler = h
    },
    builtinDirectory: dirs.builtin,
    storageDirectory: dirs.storage
  })
  runtime.register()
  return {
    runtime,
    handler: () => {
      assert.notEqual(handler, null, 'runtime.register() 应该把协议处理器装进来')
      return handler as ProtocolRequestHandler
    },
    db,
    dirs
  }
}

function writeFixture(dir: string, name: string, bytes: Buffer): string {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name)
  writeFileSync(file, bytes)
  return file
}

// ---------------------------------------------------------------------------
// 清单与"缺图"状态
// ---------------------------------------------------------------------------

test('初始状态：两套内置图位恒在最前、都取不到图、生效值是"不用背景图"，且不唠叨', () => {
  const h = makeRuntime()
  try {
    const state = h.runtime.listState()
    assert.deepEqual(
      state.slots.map((s) => s.ref),
      ['builtin:mygo', 'builtin:mujica'],
      '内置两位必须在清单最前面（界面顺序靠它）'
    )
    for (const slot of state.slots) {
      assert.equal(slot.kind, 'builtin')
      assert.equal(slot.available, false, '图还没放进去，必须如实报"取不到"')
      assert.equal(slot.url, null, '取不到就不给地址 —— 给了地址界面就会去试，那就是破图')
      assert.equal(slot.naturalWidth, null)
    }
    assert.equal(state.stored, null, '没存过就是 null，不该假装存了')
    assert.equal(state.effective, 'none')
    assert.equal(state.notice, null, '首次启动没选过背景图不是异常，别提示主人')
  } finally {
    h.dirs.cleanup()
  }
})

test('内置图放进去后就能用了：状态可读、地址是协议白名单地址、尺寸来自文件头', () => {
  const h = makeRuntime()
  try {
    writeFixture(h.dirs.builtin, 'bg-mygo.png', makePng(1920, 1080))
    const state = h.runtime.listState()
    const mygo = state.slots.find((s) => s.ref === 'builtin:mygo')
    assert.equal(mygo?.available, true)
    assert.equal(mygo?.naturalWidth, 1920)
    assert.equal(mygo?.naturalHeight, 1080)
    assert.match(String(mygo?.url), /^myave-bg:\/\/image\/builtin%3Amygo$/)
    // 另一套没放图，仍然如实说"取不到"
    assert.equal(state.slots.find((s) => s.ref === 'builtin:mujica')?.available, false)
  } finally {
    h.dirs.cleanup()
  }
})

test('文件在但不是图（拿别的文件冒充 bg-mygo.png）→ 照样算"取不到"，不骗界面', () => {
  const h = makeRuntime()
  try {
    writeFixture(h.dirs.builtin, 'bg-mygo.png', Buffer.from('这不是图片，只是绕过了后缀'))
    const mygo = h.runtime.listState().slots.find((s) => s.ref === 'builtin:mygo')
    assert.equal(mygo?.available, false)
    assert.equal(mygo?.url, null)
  } finally {
    h.dirs.cleanup()
  }
})

// ---------------------------------------------------------------------------
// 导入（三种格式 + 内容寻址 + 各种拒绝）
// ---------------------------------------------------------------------------

test('导入 png / jpg / webp 三种都能成：落盘名是内容哈希、尺寸从文件头解出、Import 完自动选中', () => {
  const h = makeRuntime()
  try {
    const source = join(h.dirs.root, 'source')
    const cases: Array<[string, Buffer, string, number, number]> = [
      ['爱音的图.png', makePng(1920, 1080), 'png', 1920, 1080],
      // 故意用错后缀（内容是 JPEG、名字写 .png）：**内容说了算**，落盘扩展名跟着内容走
      ['sakiko.png', makeJpeg(640, 360), 'jpg', 640, 360],
      ['cover.webp', makeWebp(800, 600), 'webp', 800, 600]
    ]
    for (const [name, bytes, ext, width, height] of cases) {
      const file = writeFixture(source, name, bytes)
      const state = h.runtime.importFrom(file, name)
      const slot = state.slots.find((s) => s.kind === 'custom')
      assert.notEqual(slot, undefined, `${name} 导入后应该出现在清单里`)
      assert.match(String(slot?.ref), new RegExp(`^custom:[0-9a-f]{64}\\.${ext}$`), `${name} 的落盘名必须按内容哈希`)
      assert.equal(slot?.naturalWidth, width)
      assert.equal(slot?.naturalHeight, height)
      assert.equal(slot?.label, name, '界面上要显示主人原来那个文件名')
      assert.equal(slot?.available, true)
      assert.equal(state.effective, slot?.ref, '导入完就直接用它（让主人再点一次是多余的）')
      // 库里存的必须就是那个标识
      assert.equal(h.db.rows.get('background.current'), slot?.ref)
    }
    // 落盘目录里就是三份内容寻址文件，没有别的垃圾
    const stored = readdirSync(h.dirs.storage).sort()
    assert.equal(stored.length, 3)
    for (const name of stored) assert.match(name, /^[0-9a-f]{64}\.(png|jpg|webp)$/)
  } finally {
    h.dirs.cleanup()
  }
})

test('同一张图导入两次只存一份（内容寻址），两次拿到同一个标识', () => {
  const h = makeRuntime()
  try {
    const source = join(h.dirs.root, 'source')
    const bytes = makePng(320, 240)
    const first = h.runtime.importFrom(writeFixture(source, 'a.png', bytes), 'a.png')
    const firstRef = first.effective
    const second = h.runtime.importFrom(writeFixture(source, '复制一份.png', bytes), '复制一份.png')
    assert.equal(second.effective, firstRef, '同内容 = 同一个 ref')
    assert.equal(readdirSync(h.dirs.storage).length, 1, '重复导入不该堆垃圾')
    assert.equal(second.slots.filter((s) => s.kind === 'custom').length, 1)
    assert.equal(second.slots.find((s) => s.ref === firstRef)?.label, '复制一份.png', '最近一次的原始文件名覆盖显示名')
  } finally {
    h.dirs.cleanup()
  }
})

test('导入的拒绝清单：空文件 / 超大 / 后缀不认 / 内容不是图 / 找不到 / 不是文件 —— 都要抛错且不落盘', () => {
  const h = makeRuntime()
  try {
    const source = join(h.dirs.root, 'source')
    mkdirSync(source, { recursive: true })

    assert.throws(() => h.runtime.importFrom(''), /没有拿到要导入的文件/)
    assert.throws(() => h.runtime.importFrom(join(source, '不存在的.png')), /读不到这个文件/)
    assert.throws(() => h.runtime.importFrom(source), /不是一个文件/)

    const empty = writeFixture(source, 'empty.png', Buffer.alloc(0))
    assert.throws(() => h.runtime.importFrom(empty, 'empty.png'), /空的/)

    const gif = writeFixture(source, '表情包.gif', Buffer.from('GIF89a' + '\u0000'.repeat(32), 'binary'))
    assert.throws(() => h.runtime.importFrom(gif, '表情包.gif'), /只支持 png \/ jpg \/ webp/)

    // 内容是垃圾（比如把库文件改名成 .png）：只看后缀的实现会放它过去
    const fake = writeFixture(source, 'myave.png', Buffer.from('SQLite format 3\u0000' + 'x'.repeat(64), 'binary'))
    assert.throws(() => h.runtime.importFrom(fake, 'myave.png'), /内容不是有效的 png \/ jpg \/ webp/)

    assert.equal(existsSync(h.dirs.storage), false, '一路被拒之后，导入目录一个字节都不该产生')
  } finally {
    h.dirs.cleanup()
  }
})

test('超过体积上限的图被拒（错误信息里带"多大"和"上限"）', () => {
  const h = makeRuntime()
  try {
    const source = join(h.dirs.root, 'source')
    const png = makePng(8, 8)
    const huge = Buffer.concat([png, Buffer.alloc(21 * 1024 * 1024)])
    const file = writeFixture(source, 'huge.png', huge)
    assert.throws(() => h.runtime.importFrom(file, 'huge.png'), /图片太大了（21\.0MB），上限是 20\.0MB/)
  } finally {
    h.dirs.cleanup()
  }
})

// ---------------------------------------------------------------------------
// 选择 / 删除 / 回落
// ---------------------------------------------------------------------------

test('选"不用背景图"能存上；选取不到的图会当场抛错（不写库）', () => {
  const h = makeRuntime()
  try {
    assert.equal(h.runtime.select('none').effective, 'none')
    assert.equal(h.db.rows.get('background.current'), 'none')

    assert.throws(() => h.runtime.select('builtin:mygo'), /现在取不到/)
    assert.throws(() => h.runtime.select('dark'), /标识不认识/)
    assert.throws(() => h.runtime.select(null), /标识不认识/)
    assert.throws(() => h.runtime.select('custom:' + 'f'.repeat(64) + '.png'), /现在取不到/)
    assert.equal(h.db.rows.get('background.current'), 'none', '失败的 select 不许把库改花')
  } finally {
    h.dirs.cleanup()
  }
})

test('内置图放进去之后可以选中它；删内置位被明确拒绝', () => {
  const h = makeRuntime()
  try {
    writeFixture(h.dirs.builtin, 'bg-mujica.png', makePng(1280, 720))
    const state = h.runtime.select('builtin:mujica')
    assert.equal(state.effective, 'builtin:mujica')
    assert.equal(state.notice, null)
    assert.throws(() => h.runtime.remove('builtin:mujica'), /内置默认图位不能删/)
    assert.equal(existsSync(join(h.dirs.builtin, 'bg-mujica.png')), true, '拒绝之后文件必须还在')
  } finally {
    h.dirs.cleanup()
  }
})

test('删掉正在用的导入图：文件真没了、库里的选择跟着回落到内置默认位', () => {
  const h = makeRuntime()
  try {
    const source = join(h.dirs.root, 'source')
    const imported = h.runtime.importFrom(writeFixture(source, 'x.png', makePng(100, 50)), 'x.png')
    const ref = imported.effective
    const state = h.runtime.remove(ref)
    assert.equal(existsSync(join(h.dirs.storage, ref.slice('custom:'.length))), false)
    assert.equal(state.slots.some((s) => s.ref === ref), false)
    assert.equal(h.db.rows.get('background.current'), 'builtin:mygo', '不能留一个指向空气的库值')
    assert.equal(state.effective, 'builtin:mygo')
    assert.throws(() => h.runtime.remove(ref), /已经不在了/)
    assert.throws(() => h.runtime.remove('none'), /标识不认识/)
  } finally {
    h.dirs.cleanup()
  }
})

test('图被主人从盘上删了 / 库里是坏值 → 回落并"有话直说"（notice），绝不挂一张取不到的图', () => {
  const h = makeRuntime()
  try {
    const source = join(h.dirs.root, 'source')
    const imported = h.runtime.importFrom(writeFixture(source, 'x.png', makePng(100, 50)), 'x.png')
    const storedRef = imported.effective
    // 绕过运行时直接把文件删掉（模拟"主人自己去目录里删了"）
    rmSync(join(h.dirs.storage, storedRef.slice('custom:'.length)))
    const afterDelete = h.runtime.listState()
    assert.equal(afterDelete.stored, storedRef, '库里那串值原样回报，不美化')
    assert.equal(afterDelete.effective, 'builtin:mygo', '好的值但图不在 → 回落到内置默认位')
    assert.match(String(afterDelete.notice), /找不到文件/)
  } finally {
    h.dirs.cleanup()
  }

  const bad = makeRuntime({ rows: { 'background.current': 'sunset' } })
  try {
    const state = bad.runtime.listState()
    assert.equal(state.stored, 'sunset')
    assert.equal(state.effective, 'none', '看不懂的值当"没选"，别拿它当内置选择')
    assert.match(String(state.notice), /看不懂/)
  } finally {
    bad.dirs.cleanup()
  }
})

// ---------------------------------------------------------------------------
// 协议（渲染层唯一能取到字节的入口）
// ---------------------------------------------------------------------------

test('协议处理器：能按标识取到真字节，内置与导入的都行；取不到就返回 null（主进程回 404）', () => {
  const h = makeRuntime()
  try {
    const builtinBytes = makePng(1920, 1080)
    writeFixture(h.dirs.builtin, 'bg-mygo.png', builtinBytes)
    const source = join(h.dirs.root, 'source')
    const customBytes = makeJpeg(640, 360)
    const imported = h.runtime.importFrom(writeFixture(source, 's.png', customBytes), 's.png')

    const builtin = h.handler()(`${BACKGROUND_PROTOCOL}://image/builtin%3Amygo`)
    assert.notEqual(builtin, null)
    assert.equal(Buffer.compare(builtin?.body as Buffer, builtinBytes), 0, '取到的字节必须和磁盘上一模一样')
    // 内置位的地址里没有扩展名 —— 类型必须按**文件**给，不能按地址猜（猜出来是 octet-stream 就错了）
    assert.equal(builtin?.contentType, 'image/png')

    const custom = h.handler()(String(h.runtime.listState().slots.find((s) => s.ref === imported.effective)?.url))
    assert.notEqual(custom, null)
    assert.equal(Buffer.compare(custom?.body as Buffer, customBytes), 0)
    assert.equal(custom?.contentType, 'image/jpeg')

    // 取不到的都必须是 null（→404），而不是抛错或返回空 body
    assert.equal(h.handler()('myave-bg://image/builtin%3Amujica'), null, '没放图的内置位')
    assert.equal(h.handler()('myave-bg://image/custom%3A' + 'a'.repeat(64) + '.png'), null, '不存在的导入图')
  } finally {
    h.dirs.cleanup()
  }
})

test('协议地址白名单：穿越 / 错 host / 错 scheme / 多段路径 / 空字节 / 非法编码 全部拒绝', () => {
  const evil = [
    'myave-bg://image/..%2F..%2Fdb%2Fmyave.db',
    'myave-bg://image/%2e%2e%2f%2e%2e%2fdb%2fmyave.db',
    'myave-bg://image/....//db/myave.db',
    'myave-bg://image/sub/bg-mygo.png',
    'myave-bg://image/bg-mygo.png/../myave.db',
    'myave-bg://evilhost/bg-mygo.png',
    'http://image/bg-mygo.png',
    'myave-bg://image/',
    'myave-bg://image/bg-mygo.exe',
    'myave-bg://image/bg-other.png',
    'myave-bg://image/%E0%A4%A',
    'myave-bg://image/bg-mygo.png\u0000.txt',
    '',
    'not a url'
  ]
  for (const url of evil) {
    assert.equal(parseProtocolUrl(url), null, `必须拒绝：${JSON.stringify(url)}`)
  }
  // 正例：只有"协议 + image + 一个合法标识"这一种形状能过。
  // 注意**裸文件名不算标识**（`bg-mygo.png` 是磁盘上的名字，不是 ref）：
  // 协议只认 ref，所以这种地址一律 404 —— 白名单越窄越好，别给它留"按文件名猜目录"的口子。
  assert.equal(parseProtocolUrl('myave-bg://image/bg-mygo.png'), null, '裸文件名不是标识')
  assert.equal(parseProtocolUrl('myave-bg://image/builtin%3Amygo'), 'builtin:mygo')
  assert.equal(parseProtocolUrl('myave-bg://image/none'), 'none')
})

// ---------------------------------------------------------------------------
// 重启
// ---------------------------------------------------------------------------

test('重启后选择还在（状态来自库 + 磁盘，不靠进程内存）；原始文件名不落盘，重启后回落成哈希代号', () => {
  const dirs = makeDirs()
  try {
    const source = join(dirs.root, 'source')
    const first = makeRuntime({ dirs })
    const imported = first.runtime.importFrom(writeFixture(source, '我的壁纸.png', makePng(1600, 900)), '我的壁纸.png')
    assert.equal(imported.slots.find((s) => s.ref === imported.effective)?.label, '我的壁纸.png')
    const rows = Object.fromEntries(first.db.rows)

    // "重启"：同一个库 + 同一批目录，全新的运行时实例（内存里的备忘全丢）
    const second = makeRuntime({ rows, dirs })
    const state = second.runtime.listState()
    assert.equal(state.effective, imported.effective, '重启后还是上次那张')
    const slot = state.slots.find((s) => s.ref === imported.effective)
    assert.equal(slot?.available, true)
    assert.equal(slot?.naturalWidth, 1600)
    assert.match(String(slot?.label), /^导入的图（[0-9a-f]{8}）$/, '原始文件名属于隐私，刻意不落盘')
  } finally {
    dirs.cleanup()
  }
})
