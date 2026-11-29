/**
 * 背景音乐运行时自检（P2-T07 · 主进程侧的全部逻辑）
 *
 * 和背景图那份（backgrounds/__tests__/runtime.test.ts）同一套骨架：
 * `audio/runtime.ts` **刻意不 import electron**（协议注册是注入进来的），
 * 输入只有 db + 两个目录字符串，所以在普通 node 里能把每条分支跑一遍。
 *
 * 库里那一层用**假 db**（settings 表那两条 SQL）：本文件验的是"运行时的行为"，
 * 真库 + 真协议 + 真播放走 electron 探针 scripts/audio-probe.cjs。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Database } from 'better-sqlite3'
import { createAudioRuntime, parseAudioProtocolUrl, type AudioRequestHandler } from '../runtime'
import { AUDIO_PROTOCOL } from '../../../shared/audio'

// ---------------------------------------------------------------------------
// 样例音频（结构合法；与 audio-file.test.ts 同一套造法，这里只留最小版本）
// ---------------------------------------------------------------------------

function makeWav(samples = 32): Buffer {
  const dataSize = samples * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(44100, 24)
  buf.writeUInt32LE(88200, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataSize, 40)
  return buf
}

function makeFlac(): Buffer {
  const header = Buffer.alloc(4)
  header[0] = 0x80
  header.writeUIntBE(34, 1, 3)
  const info = Buffer.alloc(34)
  info.writeUInt16BE(4096, 0)
  info.writeUInt16BE(4096, 2)
  info[10] = (44100 >> 12) & 0xff
  info[11] = (44100 >> 4) & 0xff
  info[12] = ((44100 & 0x0f) << 4) | (1 << 1) | 0
  info[13] = (15 << 4) | 0
  return Buffer.concat([Buffer.from('fLaC', 'ascii'), header, info, Buffer.alloc(32, 0x11)])
}

function makeMp3(): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(413)])
}

// ---------------------------------------------------------------------------
// 假库（settings 表那两条 SQL）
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

function makeDirs(): { root: string; builtin: string; storage: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'myave-audio-'))
  const builtin = join(root, 'assets-audio')
  const storage = join(root, 'userData-audio')
  mkdirSync(builtin, { recursive: true })
  return { root, builtin, storage, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

interface Harness {
  runtime: ReturnType<typeof createAudioRuntime>
  handler: () => AudioRequestHandler
  db: FakeDb
  dirs: ReturnType<typeof makeDirs>
}

function makeRuntime(options: { rows?: Record<string, string>; dirs?: ReturnType<typeof makeDirs> } = {}): Harness {
  const dirs = options.dirs ?? makeDirs()
  const db = fakeDb(options.rows ?? {})
  let handler: AudioRequestHandler | null = null
  const runtime = createAudioRuntime({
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
      return handler as AudioRequestHandler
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
// 清单 / 缺曲状态 / 内置位的三种扩展名
// ---------------------------------------------------------------------------

test('初始状态：两套内置位恒在最前、都取不到曲、生效值是"不用音乐"、偏好是默认值，且不唠叨', () => {
  const h = makeRuntime()
  try {
    const state = h.runtime.listState()
    assert.deepEqual(
      state.slots.map((s) => s.ref),
      ['builtin:mygo', 'builtin:mujica']
    )
    for (const slot of state.slots) {
      assert.equal(slot.available, false, '曲子还没到位，必须如实报"取不到"')
      assert.equal(slot.url, null, '取不到就不给地址 —— 给了地址界面就会去试，那就是"点了没反应"')
      assert.equal(slot.format, null)
    }
    assert.equal(state.stored, null)
    assert.equal(state.effective, 'none')
    assert.equal(state.notice, null)
    assert.deepEqual(state.prefs, { volume: 0.6, muted: false, loop: false })
  } finally {
    h.dirs.cleanup()
  }
})

test('内置音乐位：三种扩展名按 mp3 → wav → flac 顺序取第一个能用的', () => {
  const h = makeRuntime()
  try {
    // 只有 flac：也要认出来
    writeFixture(h.dirs.builtin, 'theme-mygo.flac', makeFlac())
    let mygo = h.runtime.listState().slots.find((s) => s.ref === 'builtin:mygo')
    assert.equal(mygo?.available, true)
    assert.equal(mygo?.format, 'flac')

    // 再放一个 wav：wav 排在 flac 前面，应该改用 wav
    writeFixture(h.dirs.builtin, 'theme-mygo.wav', makeWav())
    mygo = h.runtime.listState().slots.find((s) => s.ref === 'builtin:mygo')
    assert.equal(mygo?.format, 'wav', 'wav 优先级高于 flac')

    // 再放 mp3：mp3 优先级最高
    writeFixture(h.dirs.builtin, 'theme-mygo.mp3', makeMp3())
    mygo = h.runtime.listState().slots.find((s) => s.ref === 'builtin:mygo')
    assert.equal(mygo?.format, 'mp3')

    // mujica 位没放曲子，仍然如实说取不到
    assert.equal(h.runtime.listState().slots.find((s) => s.ref === 'builtin:mujica')?.available, false)
  } finally {
    h.dirs.cleanup()
  }
})

test('内置位放了个"名字对但内容不是音频"的文件 → 照样算取不到，不骗界面', () => {
  const h = makeRuntime()
  try {
    writeFixture(h.dirs.builtin, 'theme-mygo.mp3', Buffer.from('这不是音频'))
    const mygo = h.runtime.listState().slots.find((s) => s.ref === 'builtin:mygo')
    assert.equal(mygo?.available, false)
    assert.equal(mygo?.url, null)
  } finally {
    h.dirs.cleanup()
  }
})

// ---------------------------------------------------------------------------
// 导入
// ---------------------------------------------------------------------------

test('导入 mp3 / wav / flac 三种都能成：落盘名是内容哈希、格式从内容认出、导入完自动选中', () => {
  const h = makeRuntime()
  try {
    const source = join(h.dirs.root, 'source')
    const cases: Array<[string, Buffer, string, string]> = [
      ['白天的曲子.mp3', makeMp3(), 'mp3', 'mp3'],
      // 故意用错后缀（内容是 WAV、名字写 .flac）：**内容说了算**
      ['弄错后缀.flac', makeWav(), 'wav', 'wav'],
      ['夜晚.flac', makeFlac(), 'flac', 'flac']
    ]
    for (const [name, bytes, ext, format] of cases) {
      const file = writeFixture(source, name, bytes)
      const state = h.runtime.importFrom(file, name)
      const slot = state.slots.find((s) => s.kind === 'custom')
      assert.notEqual(slot, undefined, `${name} 导入后应该出现在清单里`)
      assert.match(String(slot?.ref), new RegExp(`^custom:[0-9a-f]{64}\\.${ext}$`))
      assert.equal(slot?.format, format)
      assert.equal(slot?.label, name, '界面上要显示主人原来那个文件名')
      assert.equal(state.effective, slot?.ref, '导入完就直接用它')
      assert.equal(h.db.rows.get('audio.current'), slot?.ref)
    }
    assert.equal(readdirSync(h.dirs.storage).length, 3)
  } finally {
    h.dirs.cleanup()
  }
})

test('同一首曲子导入两次只存一份（内容寻址），两次拿到同一个标识', () => {
  const h = makeRuntime()
  try {
    const source = join(h.dirs.root, 'source')
    const bytes = makeWav()
    const first = h.runtime.importFrom(writeFixture(source, 'a.wav', bytes), 'a.wav')
    const second = h.runtime.importFrom(writeFixture(source, '复制一份.wav', bytes), '复制一份.wav')
    assert.equal(second.effective, first.effective)
    assert.equal(readdirSync(h.dirs.storage).length, 1)
    assert.equal(second.slots.filter((s) => s.kind === 'custom').length, 1)
  } finally {
    h.dirs.cleanup()
  }
})

test('导入的拒绝清单：空 / 超大 / 后缀不认 / 内容不是音频 / 找不到 / 不是文件 —— 都要抛错且不落盘', () => {
  const h = makeRuntime()
  try {
    const source = join(h.dirs.root, 'source')
    mkdirSync(source, { recursive: true })

    assert.throws(() => h.runtime.importFrom(''), /没有拿到要导入的文件/)
    assert.throws(() => h.runtime.importFrom(join(source, '不存在.mp3')), /读不到这个文件/)
    assert.throws(() => h.runtime.importFrom(source), /不是一个文件/)

    const empty = writeFixture(source, 'empty.mp3', Buffer.alloc(0))
    assert.throws(() => h.runtime.importFrom(empty, 'empty.mp3'), /空的/)

    const mp4 = writeFixture(source, '视频.mp4', Buffer.from('....ftypisom'.padEnd(64, '.') + '\u0000'))
    assert.throws(() => h.runtime.importFrom(mp4, '视频.mp4'), /只支持 mp3 \/ wav \/ flac/)

    const fake = writeFixture(source, 'myave.mp3', Buffer.from('SQLite format 3\u0000' + 'x'.repeat(64)))
    assert.throws(() => h.runtime.importFrom(fake, 'myave.mp3'), /内容不是有效的 mp3 \/ wav \/ flac/)

    assert.equal(existsSync(h.dirs.storage), false, '一路被拒之后，导入目录一个字节都不该产生')
  } finally {
    h.dirs.cleanup()
  }
})

test('超过体积上限的曲子被拒（错误信息里带"多大"和"上限"）', () => {
  const h = makeRuntime()
  try {
    const source = join(h.dirs.root, 'source')
    const huge = Buffer.concat([makeWav(), Buffer.alloc(51 * 1024 * 1024)])
    const file = writeFixture(source, 'huge.wav', huge)
    assert.throws(() => h.runtime.importFrom(file, 'huge.wav'), /音频太大了（51\.0MB），上限是 50\.0MB/)
  } finally {
    h.dirs.cleanup()
  }
})

// ---------------------------------------------------------------------------
// 选择 / 删除 / 回落
// ---------------------------------------------------------------------------

test('选"不用音乐"能存上；选取不到的曲子会当场抛错（不写库）', () => {
  const h = makeRuntime()
  try {
    assert.equal(h.runtime.select('none').effective, 'none')
    assert.equal(h.db.rows.get('audio.current'), 'none')

    assert.throws(() => h.runtime.select('builtin:mygo'), /现在取不到/)
    assert.throws(() => h.runtime.select('jazz'), /标识不认识/)
    assert.throws(() => h.runtime.select(null), /标识不认识/)
    assert.throws(() => h.runtime.select('custom:' + 'f'.repeat(64) + '.mp3'), /现在取不到/)
    assert.equal(h.db.rows.get('audio.current'), 'none', '失败的 select 不许把库改花')
  } finally {
    h.dirs.cleanup()
  }
})

test('内置位放上曲子后可以选中；删内置位被明确拒绝', () => {
  const h = makeRuntime()
  try {
    writeFixture(h.dirs.builtin, 'theme-mujica.mp3', makeMp3())
    const state = h.runtime.select('builtin:mujica')
    assert.equal(state.effective, 'builtin:mujica')
    assert.equal(state.notice, null)
    assert.throws(() => h.runtime.remove('builtin:mujica'), /内置音乐位不能删/)
    assert.equal(existsSync(join(h.dirs.builtin, 'theme-mujica.mp3')), true)
  } finally {
    h.dirs.cleanup()
  }
})

test('删掉正在用的导入曲：文件真没了、库里的选择回落到内置默认位', () => {
  const h = makeRuntime()
  try {
    const source = join(h.dirs.root, 'source')
    const imported = h.runtime.importFrom(writeFixture(source, 'x.wav', makeWav()), 'x.wav')
    const ref = imported.effective
    const state = h.runtime.remove(ref)
    assert.equal(existsSync(join(h.dirs.storage, ref.slice('custom:'.length))), false)
    assert.equal(state.slots.some((s) => s.ref === ref), false)
    assert.equal(h.db.rows.get('audio.current'), 'builtin:mygo')
    assert.equal(state.effective, 'builtin:mygo')
    assert.throws(() => h.runtime.remove(ref), /已经不在了/)
    assert.throws(() => h.runtime.remove('none'), /标识不认识/)
  } finally {
    h.dirs.cleanup()
  }
})

test('曲子被从盘上删了 / 库里是坏值 → 回落并"有话直说"（notice）', () => {
  const h = makeRuntime()
  try {
    const source = join(h.dirs.root, 'source')
    const imported = h.runtime.importFrom(writeFixture(source, 'x.wav', makeWav()), 'x.wav')
    rmSync(join(h.dirs.storage, imported.effective.slice('custom:'.length)))
    const after = h.runtime.listState()
    assert.equal(after.stored, imported.effective, '库里那串值原样回报')
    assert.equal(after.effective, 'builtin:mygo', '好的值但文件不在 → 回落内置默认位')
    assert.match(String(after.notice), /找不到文件/)
  } finally {
    h.dirs.cleanup()
  }

  const bad = makeRuntime({ rows: { 'audio.current': 'sunset' } })
  try {
    const state = bad.runtime.listState()
    assert.equal(state.effective, 'none', '看不懂的值当"没选音乐"')
    assert.match(String(state.notice), /看不懂/)
  } finally {
    bad.dirs.cleanup()
  }
})

// ---------------------------------------------------------------------------
// 播放器偏好
// ---------------------------------------------------------------------------

test('偏好：音量夹到 [0,1]、非法值抛错、部分更新只动传进来的项、校验失败一项都不写', () => {
  const h = makeRuntime()
  try {
    assert.equal(h.runtime.setPrefs({ volume: 0.25 }).prefs.volume, 0.25)
    assert.equal(h.db.rows.get('audio.volume'), '0.25')

    // 超范围夹紧（不是拒绝：拖到负数/超 1 都是界面常见输入）
    assert.equal(h.runtime.setPrefs({ volume: 2 }).prefs.volume, 1)
    assert.equal(h.runtime.setPrefs({ volume: -3 }).prefs.volume, 0)
    // 非数字拒绝
    assert.throws(() => h.runtime.setPrefs({ volume: '0.5' as unknown as number }), /音量必须是 0~1 的数字/)
    assert.throws(() => h.runtime.setPrefs({ volume: Number.NaN }), /音量必须是 0~1 的数字/)

    // 开关
    assert.equal(h.runtime.setPrefs({ muted: true }).prefs.muted, true)
    assert.equal(h.runtime.setPrefs({ loop: true }).prefs.loop, true)
    assert.equal(h.db.rows.get('audio.muted'), '1')
    assert.equal(h.db.rows.get('audio.loop'), '1')
    assert.throws(() => h.runtime.setPrefs({ loop: 'yes' as unknown as boolean }), /循环开关只能是 true \/ false/)

    // 部分更新：只改循环，静音与音量不动
    const partial = h.runtime.setPrefs({ loop: false })
    assert.equal(partial.prefs.loop, false)
    assert.equal(partial.prefs.muted, true, '没传的项不许被动')
    assert.equal(partial.prefs.volume, 0)

    // 校验失败时一项都不写：静音仍是 true、循环仍是 false
    const before = { muted: h.db.rows.get('audio.muted'), loop: h.db.rows.get('audio.loop') }
    assert.throws(() => h.runtime.setPrefs({ muted: false, loop: 123 as unknown as boolean }), /循环开关只能是 true \/ false/)
    assert.equal(h.db.rows.get('audio.muted'), before.muted, '同一批里有一项非法，就不能写任何一项')

    assert.throws(() => h.runtime.setPrefs({}), /没说要改哪一项偏好/)
    assert.throws(() => h.runtime.setPrefs(null as unknown as object), /偏好参数不对/)
  } finally {
    h.dirs.cleanup()
  }
})

test('库里偏好是脏值时，那一项回默认、别的项保住（不整块丢）', () => {
  const h = makeRuntime({ rows: { 'audio.volume': '很大声', 'audio.muted': '1', 'audio.loop': '可能' } })
  try {
    const prefs = h.runtime.listState().prefs
    assert.equal(prefs.volume, 0.6, '脏音量回默认')
    assert.equal(prefs.muted, true, '同一条记录里合法的项要保住')
    assert.equal(prefs.loop, false, '认不出的开关回默认')
  } finally {
    h.dirs.cleanup()
  }
})

// ---------------------------------------------------------------------------
// 协议
// ---------------------------------------------------------------------------

test('协议处理器：能按标识取到真字节 + 正确的 content-type；取不到就 null（主进程回 404）', () => {
  const h = makeRuntime()
  try {
    const builtinBytes = makeWav()
    writeFixture(h.dirs.builtin, 'theme-mygo.wav', builtinBytes)
    const source = join(h.dirs.root, 'source')
    const customBytes = makeMp3()
    const imported = h.runtime.importFrom(writeFixture(source, 's.mp3', customBytes), 's.mp3')

    const builtin = h.handler()(`${AUDIO_PROTOCOL}://track/builtin%3Amygo`)
    assert.notEqual(builtin, null)
    assert.equal(Buffer.compare(builtin?.body as Buffer, builtinBytes), 0)
    // 内置位的地址里没有扩展名 —— 类型必须按**文件**给（猜出来是 octet-stream 就等着浏览器下载吧）
    assert.equal(builtin?.contentType, 'audio/wav')

    const custom = h.handler()(String(h.runtime.listState().slots.find((s) => s.ref === imported.effective)?.url))
    assert.notEqual(custom, null)
    assert.equal(Buffer.compare(custom?.body as Buffer, customBytes), 0)
    assert.equal(custom?.contentType, 'audio/mpeg')

    assert.equal(h.handler()('myave-audio://track/builtin%3Amujica'), null, '没放曲子的内置位')
    assert.equal(h.handler()('myave-audio://track/custom%3A' + 'a'.repeat(64) + '.mp3'), null, '不存在的导入曲')
  } finally {
    h.dirs.cleanup()
  }
})

test('协议地址白名单：穿越 / 错 host / 错 scheme / 多段路径 / 空字节 / 非法编码 全部拒绝', () => {
  const evil = [
    'myave-audio://track/..%2F..%2Fdb%2Fmyave.db',
    'myave-audio://track/%2e%2e%2f%2e%2e%2fdb%2fmyave.db',
    'myave-audio://track/sub/theme-mygo.wav',
    'myave-audio://track/theme-mygo.wav/../myave.db',
    'myave-audio://evilhost/theme-mygo.wav',
    'http://track/theme-mygo.wav',
    'myave-bg://track/theme-mygo.wav',
    'myave-audio://track/',
    'myave-audio://track/theme-other.mp3',
    'myave-audio://track/%E0%A4%A',
    'myave-audio://track/theme-mygo.wav\u0000.txt',
    '',
    'not a url'
  ]
  for (const url of evil) {
    assert.equal(parseAudioProtocolUrl(url), null, `必须拒绝：${JSON.stringify(url)}`)
  }
  // 正例：裸文件名不是标识（和背景图一个规矩）
  assert.equal(parseAudioProtocolUrl('myave-audio://track/theme-mygo.wav'), null, '裸文件名不是标识')
  assert.equal(parseAudioProtocolUrl('myave-audio://track/builtin%3Amygo'), 'builtin:mygo')
  assert.equal(parseAudioProtocolUrl('myave-audio://track/none'), 'none')
})

// ---------------------------------------------------------------------------
// 重启
// ---------------------------------------------------------------------------

test('重启后：选择与三项偏好都还在（状态来自库 + 磁盘，不靠进程内存）', () => {
  const dirs = makeDirs()
  try {
    const source = join(dirs.root, 'source')
    const first = makeRuntime({ dirs })
    const imported = first.runtime.importFrom(writeFixture(source, '我的曲子.wav', makeWav()), '我的曲子.wav')
    first.runtime.setPrefs({ volume: 0.35, muted: true, loop: true })
    const rows = Object.fromEntries(first.db.rows)

    const second = makeRuntime({ rows, dirs })
    const state = second.runtime.listState()
    assert.equal(state.effective, imported.effective, '重启后还是上次那首')
    assert.deepEqual(state.prefs, { volume: 0.35, muted: true, loop: true }, '音量/静音/循环都保持')
    const slot = state.slots.find((s) => s.ref === imported.effective)
    assert.equal(slot?.available, true)
    assert.match(String(slot?.label), /^导入的曲子（[0-9a-f]{8}）$/, '原始文件名属于隐私，刻意不落盘')
  } finally {
    dirs.cleanup()
  }
})
