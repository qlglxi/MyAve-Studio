/**
 * 画面预览（P3-T03）· 真数据探针（普通 node 即可，不开窗、不碰 Electron ABI）
 *
 * 验的是"接进桌面端"这条链在真实素材上到底通不通：
 *   1. 开发期能不能自动发现 `mygo/out`（不用主人先选目录）；
 *   2. 服务状态如实报帧图张数；
 *   3. 拿库里真实的一条台词 → 主帧 + 前后各 2 张，地址形状对、字节真读得出来；
 *   4. 穿越地址一律取不到（白名单真的在挡）；
 *   5. 文件不见了 / 没配目录时给的是"原因"，不是异常。
 *
 * 为什么不在这个探针里验数据库：better-sqlite3 是 Electron ABI，纯 node 加载不了
 * （见 AGENTS.md 的环境坑）。库那半由 `db/migrate_lines.py --verify` 与
 * `scripts/shot-probe` 里读 lines.jsonl 的同一份数据覆盖；SQL 相邻窗口另有 Python 核对。
 *
 * 跑法：cd apps\desktop && node scripts\shot-probe.cjs
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const esbuild = require('esbuild')

const desktop = path.resolve(__dirname, '..')
const repo = path.resolve(desktop, '..', '..')
const outDir = path.join(desktop, 'out', 'probes')
fs.mkdirSync(outDir, { recursive: true })

/** 把一个 TS 源文件打成 CommonJS 再 require —— 和 run-tests.cjs 同一个办法 */
function bundle(relative) {
  const output = path.join(outDir, relative.replace(/[\\/]/g, '_') + '.cjs')
  esbuild.buildSync({
    entryPoints: [path.join(desktop, 'src', relative)],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: output,
    logLevel: 'warning'
  })
  return require(output)
}

const shots = bundle('main/lines/shots.ts')
const frames = bundle('main/lines/frames.ts')
const dataPaths = bundle('main/data-paths.ts')

// 1. 开发期自动发现：仓库根下的 mygo/out（里面有 shots 子目录）
const library = dataPaths.resolveShotsLibraryDir({ isPackaged: false, userDataPath: '', appPath: desktop })
assert.ok(library, '开发期应该能自动发现 mygo/out，实际拿到 null')
assert.equal(path.resolve(library), path.join(repo, 'mygo', 'out'))

// 2. 状态：帧图目录就绪、能看到帧（数到 2000 就停是设计，不是 bug）
const service = shots.createShotService({ rootDir: () => library })
const state = service.state()
assert.equal(state.framesReady, true, '帧图目录应该被认出来')
assert.ok(state.frameCount >= 1000, `帧图数量应该很多，实际 ${state.frameCount}`)
assert.match(state.notice, /帧图目录/)

// 3. 真实画面：从帧图目录里挑同一集连续的 5 张，装配成 主帧 ±2
//    （2026-11-03 台词库换成 MyPicDB 重建后，mygo/out/lines.jsonl 是旧产物、它指的帧已删，
//     所以样本改成直接读磁盘上真实存在的帧 —— 探针要验的是"取图这条链"，不是某份旧清单。）
const shotsRoot = path.join(library, 'shots')
const episodeDirs = fs
  .readdirSync(shotsRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()
assert.ok(episodeDirs.length > 0, '帧图目录里应该有按集分的子目录')
const episode = episodeDirs[0]
const files = fs
  .readdirSync(path.join(shotsRoot, episode))
  .filter((name) => /\.(jpg|jpeg|png|webp)$/i.test(name))
  .sort()
assert.ok(files.length >= 5, `第 ${episode} 集至少要有 5 张画面，实际 ${files.length}`)
const start = Math.floor(files.length / 2) - 2
const picked = files.slice(start, start + 5).map((name, index) => ({
  id: index + 1,
  startMs: index * 1500,
  shot: `shots\\${episode}\\${name}`,
  text: `样本 ${index + 1}`
}))

const assembled = frames.assembleFrames({
  main: picked[2],
  prev: picked.slice(0, 2),
  next: picked.slice(3),
  resolve: (shot) => service.resolve(shot)
})

assert.equal(assembled.hasMain, true, '主帧应该拿得到图')
assert.deepEqual(
  assembled.frames.map((frame) => frame.offset),
  [-2, -1, 0, 1, 2]
)
for (const frame of assembled.frames) {
  assert.ok(frame.url, `offset=${frame.offset} 应该有地址`)
  assert.match(frame.url, /^myave-shot:\/\/frame\//)
}

// 4. 真的把字节读出来（协议处理器调的就是这个函数）
const hit = service.handle(assembled.frames[2].url)
assert.ok(hit, '主帧应该读得出字节')
assert.ok(hit.body.length > 1000, `主帧字节数应该像一张图，实际 ${hit.body.length}`)
assert.equal(hit.contentType, 'image/jpeg')

// 5. 白名单：穿越地址 / 缺文件 / 没配目录都给"原因"，不抛异常
assert.equal(service.handle('myave-shot://frame/..%2F..%2Fdb%2Fmyave.db'), null)
assert.equal(service.handle('myave-shot://frame/%2Fetc%2Fpasswd.jpg'), null)
assert.equal(service.handle('myave-bg://frame/shots/S01E01/a.jpg'), null)
assert.equal(service.resolve('shots/S01E01/这张不存在.jpg').reason, 'file-missing')
assert.equal(service.resolve('../secret.jpg').reason, 'bad-path')
const empty = shots.createShotService({ rootDir: () => null })
assert.equal(empty.resolve('shots/a.jpg').reason, 'not-configured')
assert.match(empty.state().notice, /还没选帧图目录/)

console.log(
  'SHOT_PROBE_OK ' +
    JSON.stringify({
      library,
      framesReady: state.framesReady,
      frameCount: state.frameCount,
      capped: state.frameCountCapped,
      episode,
      mainLine: assembled.frames[2].lineId,
      mainTime: assembled.frames[2].startMs,
      bytes: hit.body.length,
      type: hit.contentType
    })
)
process.exit(0)