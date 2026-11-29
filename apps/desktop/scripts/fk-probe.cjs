/**
 * 数据层独立探针（P2-T02 自检脚本）
 *
 * 干四件事，全部在**临时库**上做，不碰开发库 db/myave.db：
 *  1. 冷启动：从零迁移出一个新库文件（证明迁移器不依赖 Python，只读 db/schema.sql，六表 + FTS 齐全）；
 *  2. 外键：证明本连接 PRAGMA foreign_keys 是 ON，且非法 episode_id 真被拒；
 *  3. 反证：把 DDL 里的 REFERENCES 拆掉再插同样的非法数据 —— 应该插得进去，
 *     说明第 2 条的「被拒」确实来自外键约束，而不是别的原因；
 *  4. FTS 往返 + 重复迁移幂等。
 *
 * 跑法（**必须用 electron 自带的 node 跑**，见下面这段说明）：
 *   cd <工作区>\apps\desktop            # 盘符会变（本机见过 D: 和 E:），按实际取的
 *   & '<盘符>:\toolchain\node\npm.cmd' run build
 *   Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   & '<盘符>:\toolchain\node\node.exe' 'node_modules\electron\cli.js' scripts\fk-probe.cjs '..\..\db\_fk_probe.db'
 *   （或者直接 npm run probe:db —— 临时库路径已写在 package.json 里）
 *
 * 为什么不能用普通 node.exe 直接跑：
 *   better-sqlite3 的 .node 二进制必须匹配宿主 ABI。为了让 Electron 33（ABI 130）能加载，
 *   已经把二进制换成了 electron-v130 预编译包；于是 Node 22（ABI 127）反过来加载不了。
 *   换句话说：这个探针跑在 electron 的 node 上，用的就是应用真正会加载的那份二进制。
 */
const { existsSync, rmSync, statSync } = require('node:fs')
const { resolve } = require('node:path')

const tmpDb = process.argv[2]
if (!tmpDb) {
  console.error('用法：electron <cli.js> scripts/fk-probe.cjs <临时库路径>')
  process.exit(2)
}

// 打出来的产物是 CJS（out/main/data-layer.js），数据层本身不 import electron
const data = require(resolve(__dirname, '..', 'out/main/data-layer.js'))
const Database = require('better-sqlite3')

// schema.sql 一律从**仓库根**取（唯一真相源），不从构建产物里取
const schemaCandidates = [
  resolve(process.cwd(), '..', '..', 'db', 'schema.sql'), // 在 apps/desktop 下跑
  resolve(__dirname, '..', '..', '..', 'db', 'schema.sql') // 万一 cwd 不是 apps/desktop
]
const schemaSql = schemaCandidates.find((p) => existsSync(p))
if (!schemaSql) {
  console.error(`找不到 schema.sql，找过：\n  ${schemaCandidates.join('\n  ')}`)
  process.exit(2)
}

const checks = []
const add = (ok, msg) => checks.push({ ok: Boolean(ok), msg })

// ---------------------------------------------------------------------------
// 准备：清掉上次遗留的临时库（含 WAL/DELETE 的伴生文件）
// ---------------------------------------------------------------------------
for (const suffix of ['', '-journal', '-wal', '-shm']) {
  const f = tmpDb + suffix
  if (existsSync(f)) rmSync(f, { force: true })
}

// ---------------------------------------------------------------------------
// 1. 冷启动迁移（内存库先跑一次，验证版本与分词器）
// ---------------------------------------------------------------------------
const schema = data.readSchemaSql(schemaSql)
const memory = new Database(':memory:')
const migrated = data.migrate(memory, schema)
add(migrated.version === 1, `迁移后 schema 版本 = ${migrated.version}（期望 1）`)
add(migrated.applied.join(',') === '1', `本次应用的版本 = [${migrated.applied.join(',')}]（期望 [1]）`)
add(migrated.tokenizer === 'trigram', `FTS 分词器 = ${migrated.tokenizer}（期望 trigram）`)
memory.close()

// ---------------------------------------------------------------------------
// 2. 冷启动落盘：库不存在 -> openDatabase -> 六表 + lines_fts 齐全
// ---------------------------------------------------------------------------
const handle = data.openDatabase({ file: tmpDb, schema: schemaSql })
add(existsSync(tmpDb), `库文件已从零建出：${tmpDb}（${statSync(tmpDb).size} 字节）`)

const status = data.readDbStatus(handle)
add(status.schemaVersion === 1, `readDbStatus().schemaVersion = ${status.schemaVersion}（期望 1）`)
for (const t of ['episodes', 'lines', 'characters', 'sessions', 'messages', 'settings']) {
  add(status.tables.includes(t), `六表之一存在：${t}`)
}
add(
  status.tables.includes('lines_fts'),
  `FTS5 虚表存在：lines_fts（影子表 ${status.tables.filter((n) => n.startsWith('lines_fts_')).join(' / ')}）`
)

const linesCols = data.readTableColumns(handle.db, 'lines')
const needCols = ['text', 'alt', 'start_ms', 'end_ms', 'importance', 'analysis', 'ext_id', 'shot']
const missCols = needCols.filter((c) => !linesCols.includes(c))
add(missCols.length === 0, `lines 关键字段齐全（缺：${missCols.join(',') || '无'}）`)

const idx = data.readIndexNames(handle.db)
const needIdx = ['idx_lines_episode_start', 'idx_lines_character', 'idx_messages_session']
add(needIdx.every((i) => idx.includes(i)), `三条必需索引存在（现行索引 ${idx.length} 个）`)

const trig = data.readTriggerNames(handle.db)
const needTrig = ['lines_fts_ai', 'lines_fts_ad', 'lines_fts_au']
add(needTrig.every((t) => trig.includes(t)), `FTS 同步触发器齐全（现行触发器 ${trig.length} 个）`)

// ---------------------------------------------------------------------------
// 3. 外键：ON + 真拦得住
// ---------------------------------------------------------------------------
add(data.foreignKeysOn(handle.db), 'PRAGMA foreign_keys 在本连接上 = ON')
add(
  data.verifyForeignKeys(handle.db),
  '外键探针：插入 episode_id=999999999 的台词被拒绝（FOREIGN KEY constraint failed）'
)

// ---------------------------------------------------------------------------
// 4. 反证：把 REFERENCES episodes(id) 去掉，同样的非法插入应该能成功
// ---------------------------------------------------------------------------
const orphan = new Database(':memory:')
orphan.exec(schema.replace(/REFERENCES\s+episodes\(id\)/gi, 'REFERENCES __no_such_table__(id)'))
orphan.pragma('foreign_keys = OFF')
let orphanInserted = false
let orphanNote = ''
try {
  orphan.prepare('INSERT INTO lines(episode_id, start_ms, end_ms, text) VALUES (?, 0, 1, ?)').run(999999999, 'orphan-probe')
  orphanInserted = true
  orphanNote = '去掉外键后同样的非法插入成功了'
} catch (err) {
  orphanNote = `意外失败：${err.message}`
}
add(orphanInserted, `反证成立：${orphanNote}（所以第 3 条的「被拒」确实来自外键）`)
orphan.close()

// ---------------------------------------------------------------------------
// 5. FTS 往返（触发器同步链路，SAVEPOINT 内跑完即回滚）
// ---------------------------------------------------------------------------
add(data.verifyFtsRoundTrip(handle.db), 'FTS 往返：新插台词能被 lines_fts MATCH 到')

// ---------------------------------------------------------------------------
// 6. 幂等：同一份 schema 再迁移一次，不该升版本也不该报错
// ---------------------------------------------------------------------------
const again = data.migrate(handle.db, schema)
add(
  again.applied.length === 0 && again.version === 1,
  `重复迁移幂等：applied=[${again.applied.join(',')}] version=${again.version}`
)

// ---------------------------------------------------------------------------
// 7. 首次播种（打包版必需的那一步）：同一份 db/seed/*.json
// ---------------------------------------------------------------------------
const seedDir = resolve(__dirname, '..', '..', '..', 'db', 'seed')
// 第二份 seed 失败时，两张表必须一起回滚；否则下一次启动会永远跳过半库。
const rollbackDb = new Database(':memory:')
data.migrate(rollbackDb, schema)
rollbackDb.exec("CREATE TRIGGER reject_seed BEFORE INSERT ON characters BEGIN SELECT RAISE(ABORT, 'seed failure'); END")
try {
  data.seedDefaults(rollbackDb, { seedDir })
  add(false, '故障注入必须拒绝角色播种')
} catch {
  add(rollbackDb.prepare('SELECT count(*) AS n FROM episodes').get().n === 0,
    '角色播种失败时，剧集也回滚，避免永久半库')
}
rollbackDb.exec('DROP TRIGGER reject_seed')
const recovered = data.seedDefaults(rollbackDb, { seedDir })
add(!recovered.skipped && recovered.characters.total === 10, '失败后下次播种能够恢复')
rollbackDb.prepare("UPDATE characters SET persona = 'user edited' WHERE slug = 'anon'").run()
data.seedDefaults(rollbackDb, { seedDir })
add(rollbackDb.prepare("SELECT persona FROM characters WHERE slug = 'anon'").get()?.persona === 'user edited',
  '正常重启不覆盖用户修改的角色卡')
rollbackDb.close()
const seeded = data.seedDefaults(handle.db, { seedDir, onlyIfEmpty: true })
add(seeded.skipped === false, `空库上会播种（skipped=${seeded.skipped}）`)
add(
  seeded.episodes.total === 26 && seeded.characters.total === 10,
  `播种后 episodes=${seeded.episodes.total}（应 26）characters=${seeded.characters.total}（应 10）`
)
add(
  handle.db.prepare('SELECT count(*) AS n FROM characters WHERE avatar IS NOT NULL').get().n === 0,
  '播种不写假头像：characters.avatar 全是 NULL（等主人出图）'
)
add(
  handle.db.prepare('SELECT count(DISTINCT slug) AS n FROM characters').get().n === 10,
  '播种后 slug 不重复（characters 唯一约束的 upsert 生效）'
)
const dialoguesOk = handle.db
  .prepare('SELECT slug, example_dialogue FROM characters')
  .all()
  .every((row) => {
    try {
      const groups = JSON.parse(row.example_dialogue)
      return Array.isArray(groups) && groups.length >= 2
    } catch {
      return false
    }
  })
add(dialoguesOk, '每个角色的 example_dialogue 都能解析出 ≥2 组对白')

// 幂等 + 保护主人的改动：库里有数据时再播一次必须整段跳过
const againSeed = data.seedDefaults(handle.db, { seedDir, onlyIfEmpty: true })
add(againSeed.skipped === true, `库里已有数据 → 复跑整段跳过（skipped=${againSeed.skipped}）`)
const forced = data.seedDefaults(handle.db, { seedDir, onlyIfEmpty: false })
add(
  forced.episodes.inserted === 0 && forced.characters.inserted === 0,
  `强制复跑也不新增行（episodes +${forced.episodes.inserted} / characters +${forced.characters.inserted}）`
)

// ---------------------------------------------------------------------------
// 8. 台词检索（P3-T02 数据半）：真库 + FTS/降级两条路径
//    真台词要等主人给字幕（P3-T01），这里先插几条**构造数据**把 SQL 路径验穿。
// ---------------------------------------------------------------------------
const searchEp = handle.db.prepare('SELECT id, series, episode_no FROM episodes ORDER BY id LIMIT 2').all()
const searchChars = handle.db.prepare('SELECT id, slug FROM characters ORDER BY id LIMIT 2').all()
const insertLine = handle.db.prepare(
  `INSERT INTO lines(ext_id, episode_id, character_id, start_ms, end_ms, mid_ms, duration_ms, shot, text, alt, kind, speaker)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
)
insertLine.run('probe-1', searchEp[0].id, searchChars[0].id, 1000, 3000, 2000, 2000, 'shot-1', '春日影を歌おう', null, 'dialogue', 'tomori')
insertLine.run('probe-2', searchEp[0].id, searchChars[1].id, 5000, 7000, 6000, 2000, 'shot-2', '灯和灯都在这里', null, 'dialogue', 'anon')
insertLine.run('probe-3', searchEp[1].id, null, 1000, 2000, 1500, 1000, 'shot-3', '百分号 100% 的测试', 'percent test', 'dialogue', null)

const ftsHit = data.searchLines(handle.db, '春日影')
add(ftsHit.mode === 'fts', `≥3 字符走 FTS（mode=${ftsHit.mode}）`)
add(ftsHit.total === 1 && ftsHit.items.length === 1, `FTS 命中数正确（total=${ftsHit.total}）`)
add(
  JSON.stringify(ftsHit.items[0].spans) === JSON.stringify([[0, 3]]),
  `命中区间正确（spans=${JSON.stringify(ftsHit.items[0]?.spans)}）`
)
add(ftsHit.items[0].characterSlug === searchChars[0].slug, '检索结果带出角色 slug（界面要显示说话人）')

// 关键回归：中文两字词必须**降级**且真能搜到（FTS5 trigram 对 <3 字符静默返回 0）
const shortHit = data.searchLines(handle.db, '春日')
add(shortHit.mode === 'like', `两字词降级 LIKE（mode=${shortHit.mode}）`)
add(shortHit.warning !== null && shortHit.warning.includes('降级'), '降级必须带 warning，不许静默')
add(shortHit.total >= 1, `两字词搜得到（total=${shortHit.total}）—— 修的就是「静默 0 条」这个坑`)

// 大小写不敏感 + 多词 AND
add(data.searchLines(handle.db, 'PERCENT TEST').total >= 1, '多词（且大小写不敏感）走 alt 也能命中')

// 筛选：按季 / 按集 / 按角色
const bySeries = data.searchLines(handle.db, '春日影', { series: searchEp[0].series })
add(bySeries.total === 1, `按季筛选生效（total=${bySeries.total}）`)
const byOtherSeries = data.searchLines(handle.db, '春日影', { series: 'avemujica' })
add(byOtherSeries.total === 0, `按另一季筛选应为 0（total=${byOtherSeries.total}）`)
const byCharacter = data.searchLines(handle.db, '春日影', { characterId: searchChars[1].id })
add(byCharacter.total === 0, `按角色筛选生效：换成另一个角色就搜不到（total=${byCharacter.total}）`)
const byEpisode = data.searchLines(handle.db, '春日影', { episodeNo: searchEp[0].episode_no })
add(byEpisode.total === 1, `按集筛选生效（total=${byEpisode.total}）`)

// 空查询与非法输入不许炸
const emptyHit = data.searchLines(handle.db, '   ')
add(emptyHit.mode === 'empty' && emptyHit.items.length === 0, '空查询返回 empty，不发 SQL')
add(data.searchLines(handle.db, '"""').mode === 'empty', '只有引号的查询也算空（切词后没词）')

// 片段与计数上限：命中数封顶时 totalCapped 必须为真（界面要如实标注）
const capped = data.searchLines(handle.db, '灯', { countCap: 1 })
add(capped.total === 1 && capped.totalCapped === true, `计数封顶要如实标注（capped=${capped.totalCapped}）`)
const exact = data.searchLines(handle.db, '灯', { countCap: 1, exactCount: true })
add(exact.total >= 1 && exact.totalCapped === false, `exactCount 时不给封顶（total=${exact.total}）`)

// 只读：检索不该改任何数据
const linesBefore = data.countLines(handle.db)
data.searchLines(handle.db, '灯')
add(data.countLines(handle.db) === linesBefore, '检索是只读的（行数没变）')

// 清掉构造数据，别留在探针库里冒充真台词
handle.db.prepare("DELETE FROM lines WHERE ext_id LIKE 'probe-%'").run()
add(data.countLines(handle.db) === 0, '构造的探针台词已清掉（库里仍是 0 条真台词）')

handle.db.close()

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------
console.log(`probe db  : ${tmpDb}`)
console.log(`schema.sql: ${schemaSql}`)
for (const c of checks) {
  console.log(`  [${c.ok ? 'OK  ' : 'FAIL'}] ${c.msg}`)
}
const failed = checks.filter((c) => !c.ok)
console.log(`结果：${checks.length - failed.length}/${checks.length} 通过`)
process.exit(failed.length === 0 ? 0 : 1)
