/**
 * 真机探针 · 字幕导入（P3-T01 验收）
 *
 * 跑法（**必须在 electron 里跑**：better-sqlite3 是 Electron ABI，纯 node 加载不了）：
 *   Remove-Item Env:\ELECTRON_RUN_AS_NODE
 *   npm run probe:subtitles
 *
 * 它验四件事，每一件都是任务书里写死的验收点：
 *   1. 三种编码（UTF-8 / GBK / Big5）各放一份样本都能正确解析、不乱码；
 *   2. 没有 ASS 覆盖标签残留（不许出现 {\pos...} 这类）；
 *   3. 入库后行数正确、episode_id 正确关联（外键不为空）；
 *   4. **同一份字幕再导一次不会翻倍**（幂等），且检索能立刻命中新导入的台词。
 *
 * 库是临时库（内存里建 + schema.sql 建表 + 只塞需要的几集），跑完不留文件。
 */
const { app } = require('electron')
const http = require('node:http')
const path = require('node:path')
const fs = require('node:fs')
const esbuild = require('esbuild')

if (process.env.ELECTRON_RUN_AS_NODE) {
  console.error('这个探针必须在真 electron 里跑（先 Remove-Item Env:\\ELECTRON_RUN_AS_NODE）')
  app.exit(2)
}

const DESKTOP = path.resolve(__dirname, '..')
const REPO = path.resolve(DESKTOP, '..', '..')
const OUT = path.join(DESKTOP, 'out', 'probe', 'subtitles-entry.cjs')

let pass = 0
let fail = 0
function check(ok, label, extra = '') {
  if (ok) {
    pass += 1
    console.log(`  ok  ${label}`)
  } else {
    fail += 1
    console.log(`  FAIL ${label}${extra ? ' :: ' + extra : ''}`)
  }
}

/** 三种编码的样本：内容一样，字节不同 */
const UTF8_SRT = [
  '1',
  '00:00:01,000 --> 00:00:03,000',
  '春日影，真好听',
  '',
  '2',
  '00:00:08,000 --> 00:00:10,000',
  '一起当迷路的孩子吧',
  ''
].join('\n')

/** 真 GBK（gb18030）字节：同上两句 */
const GBK_SRT = Buffer.from(
  'MQowMDowMDowMSwwMDAgLS0+IDAwOjAwOjAzLDAwMAq0usjV07CjrNXmusPM/QoKMgowMDowMDowOCwwMDAgLS0+IDAwOjAwOjEwLDAwMArSu8bwtbHD1MK3tcS6otfTsMkKCg==',
  'base64'
)
/** 真 Big5 字节：繁体「春日影，真好聽」 */
const BIG5_SRT = Buffer.from(
  'MQowMDowMDowMSwwMDAgLS0+IDAwOjAwOjAzLDAwMAqsS6TpvHahQa91pm7FpQoK',
  'base64'
)

/** 带 OP 样式、覆盖标签、Comment、Sign 的 ASS：用来验"过滤与清洗" */
const ASS_SAMPLE = [
  '[Script Info]',
  'ScriptType: v4.00+',
  '',
  '[V4+ Styles]',
  'Format: Name, Fontname',
  'Style: Default,Arial',
  'Style: OP,Arial',
  '',
  '[Events]',
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  'Dialogue: 0,0:00:01.00,0:00:03.50,Default,,0,0,0,,{\\pos(320,240)}春日影，真好听',
  'Dialogue: 0,0:00:03.60,0:00:05.00,Default,,0,0,0,,一起当迷路的孩子吧',
  'Dialogue: 0,0:00:05.10,0:00:06.00,OP,,0,0,0,,这就是我的歌',
  'Comment: 0,0:00:06.10,0:00:07.00,Default,,0,0,0,,特效占位',
  'Dialogue: 0,0:00:07.00,0:00:09.00,Sign,,0,0,0,,羽丘女子学园'
].join('\n')

function buildHarness() {
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  esbuild.buildSync({
    entryPoints: [path.join(__dirname, '__fixtures__', 'subtitles-entry.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: OUT,
    // electron 必须 external：它是运行时由 electron 进程提供的，打进 bundle 后
    // 它自己的 index.js 会去找 path.txt（__dirname 变成 out/probe）→ 报 "Electron failed to install correctly"
    external: ['better-sqlite3', 'electron'],
    logLevel: 'warning',
    alias: {
      '@shared': path.join(DESKTOP, 'src', 'shared'),
      '@main': path.join(DESKTOP, 'src', 'main')
    }
  })
}

app.whenReady().then(async () => {
  const Database = require('better-sqlite3')
  const harness = require(OUT)
  const {
    parseSubtitle,
    guessEpisode,
    importSubtitleCues,
    countSubtitleLines,
    subtitleExtIdPrefix,
    searchLines,
    collectExportRows,
    buildCsv,
    buildTxt,
    readLinesOverview,
    writeEpisodeTitle,
    writeLineImportance,
    writeLineCharacter,
    listLines,
    listChatCharacters,
    createChatSession,
    appendChatMessage,
    readChatMessages,
    updateChatSessionTitle,
    listChatSessions,
    deleteChatSession,
    listCharacterRows,
    saveCharacter,
    deleteCharacter,
    importCharacterCards,
    exportCharacterCards,
    readCharacterRecord,
    CharacterFieldError,
    pickQuote,
    readQuietHours,
    readPetCharacterSlug,
    resetRecentQuotes,
    recentQuoteCount,
    writeSetting,
    readSetting,
    readPetSettings,
    writePetSettings,
    resetPetSettings,
    resolvePetChatTarget,
    reminderMessage,
    isReminderDue,
    candidateInstallPaths,
    detectComfyUiInstallation,
    toWorkbenchProbe,
    createComfyClient,
    defaultTransport,
    gpuTier,
    describeDevice
  } = harness

  // ── 建临时库：真 schema.sql，只塞需要的几集 ────────────────────────────
  const db = new Database(':memory:')
  db.exec(fs.readFileSync(path.join(REPO, 'db', 'schema.sql'), 'utf8'))
  // 用单独的内存库验证真实的 v1 → v2 字段迁移。
  const legacyDb = new Database(':memory:')
  try {
    legacyDb.exec(fs.readFileSync(path.join(REPO, 'db', 'schema.sql'), 'utf8'))
    const previous = require('../src/main/data/character-dialogue-v1.json').tomori
    const seedDir = path.join(REPO, 'db', 'seed')
    const latest = JSON.parse(fs.readFileSync(path.join(seedDir, 'characters.json'), 'utf8'))
      .find((card) => card.slug === 'tomori')
    legacyDb.prepare(`INSERT INTO characters
      (slug, name, band, is_default, persona, greeting, example_dialogue, temperature)
      VALUES ('tomori', '灯', 'mygo', 1, ?, ?, ?, ?)`)
      .run('用户人设', previous.greeting, previous.example_dialogue, 0.42)
    const refresh = harness.refreshDefaultCharacters(legacyDb, { seedDir })
    const card = legacyDb.prepare("SELECT * FROM characters WHERE slug = 'tomori'").get()
    check(refresh.updated === 1 && card.persona === '用户人设' && card.temperature === 0.42,
      '升级保留用户改过的人设和温度')
    check(card.greeting === latest.greeting && card.example_dialogue === latest.example_dialogue,
      '同一角色的原版问候语和示例升级为新版本')
    check(harness.refreshDefaultCharacters(legacyDb, { seedDir }).skipped, '二次启动跳过已完成的迁移')
  } finally {
    legacyDb.close()
  }

  const insertEpisode = db.prepare('INSERT INTO episodes (series, episode_no, title) VALUES (?, ?, ?)')
  for (const series of ['mygo', 'avemujica']) {
    for (let no = 1; no <= 13; no += 1) insertEpisode.run(series, no, null)
  }
  // 10 个角色（概览要按角色分组；这里只塞最小字段，persona 给空串满足 NOT NULL）
  // 模拟真库：这 10 个都是内置角色（is_default = 1），后面要验"内置不许删"
  const insertCharacter = db.prepare(
    'INSERT INTO characters (slug, name, band, persona, is_default) VALUES (?, ?, ?, ?, 1)'
  )
  const roster = [
    ['tomori', '高松灯', 'mygo'],
    ['anon', '千早爱音', 'mygo'],
    ['rana', '要乐奈', 'mygo'],
    ['soyo', '长崎爽世', 'mygo'],
    ['taki', '椎名立希', 'mygo'],
    ['sakiko', '丰川祥子', 'avemujica'],
    ['mutsumi', '若叶睦', 'avemujica'],
    ['umiri', '八幡海铃', 'avemujica'],
    ['nyamu', '祐天寺若麦', 'avemujica'],
    ['uika', '三角初华', 'avemujica']
  ]
  for (const [slug, name, band] of roster) insertCharacter.run(slug, name, band, '')

  console.log('\n[1] 三种编码都能解析，且不乱码')
  const utf8 = parseSubtitle({ fileName: 'MyGO S01E01.srt', buffer: Buffer.from(UTF8_SRT, 'utf8') })
  const gbk = parseSubtitle({ fileName: 'MyGO S01E02.srt', buffer: GBK_SRT })
  const big5 = parseSubtitle({ fileName: 'Mujica S02E01.srt', buffer: BIG5_SRT })
  check(utf8.cues.length === 2, 'UTF-8 解析出 2 条', String(utf8.cues.length))
  check(utf8.cues[0].text === '春日影，真好听', 'UTF-8 文本正确', utf8.cues[0].text)
  check(gbk.encoding === 'gb18030', 'GBK 被认成 gb18030', gbk.encoding)
  check(gbk.cues.some((c) => c.text.includes('迷路')), 'GBK 解出中文而不是乱码', JSON.stringify(gbk.cues.map((c) => c.text)))
  check(big5.encoding === 'big5', 'Big5 被认成 big5', big5.encoding)
  check(big5.cues.some((c) => c.text.includes('春日影')), 'Big5 解出中文', JSON.stringify(big5.cues.map((c) => c.text)))

  console.log('\n[2] ASS 清洗：无标签残留、OP/注释/画面文字都被分出')
  const ass = parseSubtitle({ fileName: 'MyGO S01E03.ass', buffer: Buffer.from(ASS_SAMPLE, 'utf8') })
  const assText = ass.cues.map((c) => c.text).join('\n')
  check(/\{\\|\\pos|\\fad|\\N/.test(assText) === false, '没有覆盖标签残留', assText)
  check(ass.dropped.byStyle === 1, 'OP 样式被丢掉 1 条', String(ass.dropped.byStyle))
  check(ass.dropped.comment === 1, 'Comment 行被记数', String(ass.dropped.comment))
  check(ass.dropped.sign === 1, 'Sign 画面文字默认不入库', String(ass.dropped.sign))
  check(ass.cues.length === 1, '两条默认样式按断句合并成 1 条', String(ass.cues.length))

  console.log('\n[3] 季 / 集推断')
  const guess1 = guessEpisode('D:/番剧/MyGO/BanG Dream S01E03.ass')
  check(guess1.series === 'mygo' && guess1.episodeNo === 3, 'S01E03 → mygo 第 3 集', JSON.stringify(guess1))
  const guess2 = guessEpisode('D:/番剧/mujica/[04].srt')
  check(guess2.series === 'avemujica' && guess2.episodeNo === 4, '目录名 + [04] → avemujica 第 4 集', JSON.stringify(guess2))
  const guess3 = guessEpisode('D:/下载/随便.ass')
  check(guess3.series === null && guess3.problems.length === 2, '认不出季与集时给两条原因', JSON.stringify(guess3.problems))

  console.log('\n[4] 入库：行数、外键、幂等、检索立刻命中')
  const first = importSubtitleCues(db, [
    { fileName: 'MyGO S01E03.ass', series: 'mygo', episodeNo: 3, cues: ass.cues },
    { fileName: 'MyGO S01E01.srt', series: 'mygo', episodeNo: 1, cues: utf8.cues },
    { fileName: 'MyGO S01E02.srt', series: 'mygo', episodeNo: 2, cues: gbk.cues }
  ])
  check(first.inserted === 5, '一批三份共写入 5 条', String(first.inserted))
  check(first.updated === 0, '第一次导入没有覆盖', String(first.updated))
  const rows = db.prepare('SELECT COUNT(*) AS n FROM lines').get().n
  check(rows === 5, 'lines 表就是 5 行', String(rows))
  const nullFk = db.prepare('SELECT COUNT(*) AS n FROM lines WHERE episode_id IS NULL').get().n
  check(nullFk === 0, 'episode_id 没有空值（外键都关联上了）', String(nullFk))
  const ep3Rows = db
    .prepare("SELECT l.text FROM lines l JOIN episodes e ON e.id = l.episode_id WHERE e.series = 'mygo' AND e.episode_no = 3")
    .all()
  check(
    ep3Rows.length === ass.cues.length,
    '第 3 集里只有 ASS 那一份的行（按集反查正确）',
    JSON.stringify(ep3Rows)
  )

  // 同一份再导一次：应全部算"覆盖"，行数不变
  const second = importSubtitleCues(db, [
      { fileName: 'MyGO S01E03.ass', series: 'mygo', episodeNo: 3, cues: ass.cues },
      { fileName: 'MyGO S01E01.srt', series: 'mygo', episodeNo: 1, cues: utf8.cues },
      { fileName: 'MyGO S01E02.srt', series: 'mygo', episodeNo: 2, cues: gbk.cues }
  ])
  const rows2 = db.prepare('SELECT COUNT(*) AS n FROM lines').get().n
  check(rows2 === 5, '重复导入后行数不变（幂等）', String(rows2))
  check(second.inserted === 5 && second.updated === 5, '重复导入算"覆盖 5 条"', `${second.inserted}/${second.updated}`)

  // 0 条的文件：跳过，且不删掉已有数据
  const third = importSubtitleCues(db, [
    { fileName: '空字幕.ass', series: 'mygo', episodeNo: 3, cues: [] }
  ])
  const rows3 = db.prepare('SELECT COUNT(*) AS n FROM lines').get().n
  check(third.skippedFiles === 1 && rows3 === 5, '0 条的文件被跳过，已有数据没被动', `${third.skippedFiles}/${rows3}`)

  // 检索：刚导进去的台词要立刻能搜到（FTS 触发器工作）
  const hit = searchLines(db, '迷路', {})
  check(hit.total >= 1 && hit.items.length >= 1, '导入后立刻能检索到', `${hit.total}/${hit.items.length}`)
  check(
    hit.items.some((item) => item.text.includes('迷路')),
    '命中的就是刚导进去那句',
    JSON.stringify(hit.items.map((item) => item.text))
  )
  const prefix = subtitleExtIdPrefix('mygo', 3)
  check(countSubtitleLines(db, 'mygo', 3) === ass.cues.length, 'ext_id 前缀统计与之相符', `${prefix}${countSubtitleLines(db, 'mygo', 3)}`)

  console.log('\n[5] 导出（P3-T07）：跟随筛选、BOM、上限如实')
  const expAll = collectExportRows(db, { query: '迷路' })
  check(expAll.rows.length >= 1, '按关键词取到导出行', String(expAll.rows.length))
  const expSeries = collectExportRows(db, { query: '', series: 'mygo', episodeNo: 1 })
  check(expSeries.rows.length === 2, '带筛选取数正确（mygo 第 1 集 2 条）', String(expSeries.rows.length))
  check(
    expSeries.rows.every((row) => row.series === 'mygo' && row.episodeNo === 1),
    '导出行里不含别的季/集（没有无视筛选导全库）',
    JSON.stringify(expSeries.rows.map((row) => `${row.series}:${row.episodeNo}`))
  )
  const expNone = collectExportRows(db, { query: '这句话库里绝对没有' })
  check(expNone.rows.length === 0, '搜不到时导 0 行（不编造）', String(expNone.rows.length))
  const capped = collectExportRows(db, { query: '' }, 2)
  check(capped.truncated === true && capped.rows.length === 2, '撞上限时 truncated 如实', `${capped.truncated}/${capped.rows.length}`)
  const csv = buildCsv(expSeries.rows)
  check(csv.charCodeAt(0) === 0xfeff, 'csv 以 UTF-8 BOM 开头（Excel 不乱码）', String(csv.charCodeAt(0)))
  check(csv.slice(1).trimEnd().split('\r\n').length === expSeries.rows.length + 1, 'csv 行数 = 表头 + 每条一行')
  const txt = buildTxt(expSeries.rows, {
    query: '',
    series: 'mygo',
    episodeNo: 1,
    characterName: null,
    exportedAt: '2026/10/20 15:30:00',
    count: expSeries.rows.length,
    truncated: false,
    limit: 5000
  })
  check(txt.charCodeAt(0) === 0xfeff, 'txt 也带 BOM', String(txt.charCodeAt(0)))
  check(txt.includes('季：S1 · MyGO!!!!!'), 'txt 抬头写明筛选条件')
  check(txt.includes('导出条数：2'), 'txt 抬头写明条数')

  console.log('\n[6] 剧情浏览（P3-T06）：概览 / 未标注不混入角色 / 标题与名场面可持久化')
  const ov1 = readLinesOverview(db)
  check(ov1.episodes.length === 26, '概览里 26 集一条不少', String(ov1.episodes.length))
  check(ov1.characters.length === 10, '概览里 10 个角色', String(ov1.characters.length))
  check(ov1.totalLines === 5, '总台词数 5', String(ov1.totalLines))
  check(ov1.unlabeledCount === 5, '字幕导入的台词没有任何角色标注 → 全部计入未标注', String(ov1.unlabeledCount))
  check(
    ov1.characters.every((row) => row.lineCount === 0),
    '未标注的台词没有被摊进任何角色（红线）',
    JSON.stringify(ov1.characters.map((row) => `${row.name}:${row.lineCount}`))
  )
  check(ov1.landmarks.length === 0, '还没标名场面时列表为空', String(ov1.landmarks.length))

  check(writeEpisodeTitle(db, 'mygo', 3, '春日影') === true, '补录集标题成功')
  const ov2 = readLinesOverview(db)
  check(
    ov2.episodes.some((row) => row.series === 'mygo' && row.episodeNo === 3 && row.title === '春日影'),
    '标题写进库了（重新读概览还在）',
    JSON.stringify(ov2.episodes.find((row) => row.series === 'mygo' && row.episodeNo === 3))
  )
  check(writeEpisodeTitle(db, 'mygo', 99, 'x') === false, '不存在的集要返回 false')

  const lineId = db.prepare("SELECT id FROM lines WHERE text LIKE '%春日影%' ORDER BY id LIMIT 1").get().id
  check(writeLineImportance(db, lineId, 5) === true, '标记名场面成功')
  const ov3 = readLinesOverview(db)
  check(ov3.landmarks.length === 1 && ov3.landmarks[0].id === lineId, '名场面列表里出现了它', String(ov3.landmarks.length))
  check(ov3.landmarks[0].importance === 5, '重要度是 5')
  check(writeLineImportance(db, lineId, 1) === true, '取消标记成功')
  check(readLinesOverview(db).landmarks.length === 0, '取消后名场面列表空')
  let rejected = false
  try {
    writeLineImportance(db, lineId, 9)
  } catch {
    rejected = true
  }
  check(rejected, '越界重要度被拒（不写非法值）')

  const page = listLines(db, { series: 'mygo', episodeNo: 3 })
  check(page.total === 1 && page.items.length === 1, '按集分页取数正确', `${page.total}/${page.items.length}`)
  const unlabeledOnly = listLines(db, { onlyUnlabeled: true })
  check(unlabeledOnly.total === 5, '未标注分组按 character_id 取，条数正确', String(unlabeledOnly.total))

  console.log('\n[7] 人工标注（P3-T04 人工那一半）：标上去要能落到角色名下，也能改回未标注')
  const beforeAssign = readLinesOverview(db)
  const firstUnlabeled = db.prepare('SELECT id FROM lines WHERE character_id IS NULL ORDER BY id LIMIT 1').get()
  check(Boolean(firstUnlabeled), '库里还有未标注的台词可标', JSON.stringify(firstUnlabeled))
  const someCharacter = beforeAssign.characters[0]
  check(writeLineCharacter(db, firstUnlabeled.id, someCharacter.id) === true, '标给某个角色成功')
  const afterAssign = readLinesOverview(db)
  check(
    afterAssign.characters.find((row) => row.id === someCharacter.id).lineCount === 1,
    '这个角色的条数变成 1（真的落到 character_id 上了）',
    JSON.stringify(afterAssign.characters[0])
  )
  check(
    afterAssign.unlabeledCount === beforeAssign.unlabeledCount - 1,
    '未标注少了一条',
    `${beforeAssign.unlabeledCount} -> ${afterAssign.unlabeledCount}`
  )
  check(writeLineCharacter(db, firstUnlabeled.id, null) === true, '改回未标注成功')
  check(readLinesOverview(db).unlabeledCount === beforeAssign.unlabeledCount, '未标注数回到原值')
  let badCharacter = false
  try {
    writeLineCharacter(db, firstUnlabeled.id, 9999)
  } catch {
    badCharacter = true
  }
  check(badCharacter, '标给不存在的角色会被拒')
  check(writeLineCharacter(db, 999999, someCharacter.id) === false, '不存在的台词返回 false')

  console.log('\n[8] 聊天持久化（P4-T03）：会话与消息落库、标题可改、删会话连消息一起没')
  const chatChars = listChatCharacters(db)
  check(chatChars.length === 10, '能聊的角色 10 个', String(chatChars.length))
  check(
    chatChars.every((row) => row.hasPersona === false),
    '探针库里的角色没有人设（hasPersona=false 要如实反映，界面据此提示）',
    JSON.stringify(chatChars[0])
  )

  const session = createChatSession(db, chatChars[0].id, '和 高松灯 的对话')
  check(session.id > 0 && session.messageCount === 0, '新建会话成功且消息数为 0', JSON.stringify(session))
  const userMsg = appendChatMessage(db, session.id, 'user', '你好，我是新来的')
  const aiMsg = appendChatMessage(db, session.id, 'assistant', '……嗯。初次见面。')
  check(userMsg.id < aiMsg.id, '两条消息按 id 递增（时间顺序）')
  const back = readChatMessages(db, session.id)
  check(back.length === 2 && back[0].role === 'user' && back[1].role === 'assistant', '读回来顺序正确')
  check(back[0].content === '你好，我是新来的', '正文原样保存')

  updateChatSessionTitle(db, session.id, '你好，我是新来的')
  const afterTitle = listChatSessions(db).find((row) => row.id === session.id)
  check(afterTitle.title === '你好，我是新来的', '标题改成功', afterTitle.title)
  check(afterTitle.messageCount === 2, '会话列表带消息条数', String(afterTitle.messageCount))
  check(afterTitle.lastMessage === '……嗯。初次见面。', '会话列表带最后一条消息', String(afterTitle.lastMessage))

  check(deleteChatSession(db, session.id) === true, '删会话成功')
  const leftover = db.prepare('SELECT COUNT(*) AS n FROM messages WHERE session_id = ?').get(session.id).n
  check(leftover === 0, '消息随会话级联删除（不留孤儿）', String(leftover))
  check(deleteChatSession(db, session.id) === false, '再删一次返回 false')

  console.log('\n[9] 角色管理（P4-T04/T06）：建改删、别名导入、往返一致、非法不落库')
  const roster0 = listCharacterRows(db)
  check(roster0.length === 10, '初始 10 个角色', String(roster0.length))

  const savedSlug = saveCharacter(db, {
    slug: 'probe-char',
    name: '探针角色',
    persona: '你是探针角色。',
    greeting: '你好。',
    temperature: 0.6
  })
  check(savedSlug === 'probe-char', '新建角色成功', savedSlug)
  const roster1 = listCharacterRows(db)
  check(roster1.length === 11, '列表变成 11 个', String(roster1.length))
  const created = roster1.find((row) => row.slug === 'probe-char')
  check(created && created.isDefault === false, '自建角色 isDefault=false（能在列表里选到）', JSON.stringify(created))

  let dupSlugField = ''
  try {
    saveCharacter(db, { slug: 'probe-char', name: '另一个名字', persona: 'x' })
  } catch (err) {
    dupSlugField = err instanceof CharacterFieldError ? err.field : 'not-field-error'
  }
  check(dupSlugField === 'slug', 'slug 重复 → 报 slug 字段', dupSlugField)

  let dupNameField = ''
  try {
    saveCharacter(db, { slug: 'probe-char-2', name: '探针角色', persona: 'x' })
  } catch (err) {
    dupNameField = err instanceof CharacterFieldError ? err.field : 'not-field-error'
  }
  check(dupNameField === 'name', '名字重复 → 报 name 字段', dupNameField)

  // 常见别名 + 未知字段
  const report1 = importCharacterCards(db, [
    { char_name: '别名探针', description: '用 description 当人设', first_mes: '嗨', slug: 'alias-probe', favourite_food: '抹茶' },
    { name: '坏卡', slug: 'bad-probe' }
  ])
  check(report1.inserted === 1 && report1.updated === 0, '一张进、一张没进', JSON.stringify(report1))
  check(report1.failed.length === 1 && report1.failed[0].field === 'persona', '坏卡失败原因指明 persona 字段', JSON.stringify(report1.failed))
  check(report1.extraFieldCount === 1, '未知字段被保留（1 个）', String(report1.extraFieldCount))
  const alias = listCharacterRows(db).find((row) => row.slug === 'alias-probe')
  check(Boolean(alias), '别名卡真的进库了', JSON.stringify(alias))
  const aliasRecord = readCharacterRecord(db, alias.id)
  check(aliasRecord.extra && aliasRecord.extra.favourite_food === '抹茶', '未知字段读得回来', JSON.stringify(aliasRecord.extra))
  check(listCharacterRows(db).every((row) => row.slug !== 'bad-probe'), '坏卡没有落库（库没被污染）')

  // 往返：导出再导入，条数不变（按 slug 更新而不是重复插入）
  const cards = exportCharacterCards(db, [alias.id])
  check(cards.length === 1 && cards[0]._format === 'myave-character-card', '导出成一张卡', JSON.stringify(cards[0] && cards[0]._format))
  const beforeCount = listCharacterRows(db).length
  const report2 = importCharacterCards(db, cards)
  check(report2.updated === 1 && report2.inserted === 0, '导回来算"更新"，不是新增', JSON.stringify(report2))
  check(listCharacterRows(db).length === beforeCount, '角色总数没变（往返一致）', String(beforeCount))
  check((cards[0]).extra && cards[0].extra.favourite_food === '抹茶', '导出的卡里带着未知字段')

  // 删除：自建可删、内置不许删
  check(deleteCharacter(db, alias.id) === true, '删自建角色成功')
  check(listCharacterRows(db).length === beforeCount - 1, '删完少一个', String(listCharacterRows(db).length))
  let defaultDeleteBlocked = false
  try {
    deleteCharacter(db, listCharacterRows(db).find((row) => row.isDefault).id)
  } catch (err) {
    defaultDeleteBlocked = err instanceof CharacterFieldError
  }
  check(defaultDeleteBlocked, '内置角色不许删（会抛字段错误）')

  console.log('\n[10] 桌宠台词气泡（DP-04）：只抽本角色的台词、不连播、没数据就静默')
  resetRecentQuotes()
  const anonId = db.prepare("SELECT id FROM characters WHERE slug = 'anon'").get().id
  const sakikoId = db.prepare("SELECT id FROM characters WHERE slug = 'sakiko'").get().id
  const empty = pickQuote(db, 'sakiko')
  check(empty.quote === null && typeof empty.reason === 'string', '这个角色名下没台词 → 返回 null + 原因（绝不编）', JSON.stringify(empty))

  // 给爱音标两条台词（用已有的行，改 character_id）
  db.prepare('UPDATE lines SET character_id = ? WHERE id IN (SELECT id FROM lines ORDER BY id LIMIT 2)').run(anonId)
  const ids = db.prepare('SELECT id FROM lines WHERE character_id = ? ORDER BY id').all(anonId).map((row) => row.id)
  check(ids.length === 2, '准备了 2 条属于爱音的台词', JSON.stringify(ids))

  const firstPick = pickQuote(db, 'anon')
  check(firstPick.quote !== null && ids.includes(firstPick.quote.lineId), '抽到的是爱音名下的台词', JSON.stringify(firstPick.quote))
  check(firstPick.quote.characterName === '千早爱音', '台词归属的角色名正确', String(firstPick.quote.characterName))
  check(recentQuoteCount() === 1, '记住了刚才播过的那条')

  const seq = []
  for (let i = 0; i < 10; i += 1) {
    const picked = pickQuote(db, 'anon')
    seq.push(picked.quote ? picked.quote.lineId : null)
  }
  let consecutiveRepeat = false
  for (let i = 1; i < seq.length; i += 1) {
    if (seq[i] !== null && seq[i] === seq[i - 1]) consecutiveRepeat = true
  }
  check(consecutiveRepeat === false, '连抽 10 次没有出现同一句连播', JSON.stringify(seq))

  const sakikoAfter = pickQuote(db, 'sakiko')
  check(
    sakikoAfter.quote === null,
    '祥子名下仍然没有台词 → 不会拿爱音的台词顶上（红线）',
    JSON.stringify(sakikoAfter.quote)
  )

  const quiet = readQuietHours(db)
  check(quiet.startHour === 23 && quiet.endHour === 8, '默认免打扰 23:00–08:00', JSON.stringify(quiet))
  writeSetting(db, 'pet.quiet.start', '22')
  check(readQuietHours(db).startHour === 22, '免打扰起点可写进设置')
  check(readPetCharacterSlug(db) === 'anon', '默认桌宠角色是 anon')

  console.log('\n[11] 桌宠设置（DP-08）：默认值、越界夹紧、即时落库、恢复默认不残留')
  // 上一节写过 pet.quiet.start，这里先回到默认再断言（探针共用同一个库）
  resetPetSettings(db)
  const defaults11 = readPetSettings(db)
  check(defaults11.quietStart === 23 && defaults11.quietEnd === 8, '默认免打扰 23~8', JSON.stringify(defaults11))
  check(defaults11.quoteIntervalSec === 60 && defaults11.character === 'anon', '默认间隔 60 秒、角色 anon')

  const saved11 = writePetSettings(db, { opacity: 0, scale: 9, quoteIntervalSec: 5, character: 'sakiko' })
  check(saved11.opacity === 0.3, '透明度 0 被夹到 0.3', String(saved11.opacity))
  check(saved11.scale === 1.5, '缩放 9 被夹到 1.5', String(saved11.scale))
  check(saved11.quoteIntervalSec === 30, '间隔 5 被夹到 30', String(saved11.quoteIntervalSec))
  check(saved11.character === 'sakiko', '角色改成 sakiko')
  check(readPetSettings(db).character === 'sakiko', '重新读出来还是 sakiko（真的落库了）')

  const ignored11 = writePetSettings(db, { colour: '#ff0000' })
  check(ignored11.character === 'sakiko' && ignored11.scale === 1.5, '不认识的键被丢掉，其它设置不受影响')

  // 免打扰改为读同一份设置（DP-04 的 readQuietHours 与 DP-08 不脱节）
  writePetSettings(db, { quietStart: 22, quietEnd: 7 })
  const quiet11 = readQuietHours(db)
  check(quiet11.startHour === 22 && quiet11.endHour === 7, '免打扰时段与设置一致', JSON.stringify(quiet11))

  // 窗口位置不属于"设置"，恢复默认不该动它
  writeSetting(db, 'pet.window.x', '123')
  const afterReset11 = resetPetSettings(db)
  check(afterReset11.quoteIntervalSec === 60 && afterReset11.character === 'anon', '恢复默认回到 60 秒 / anon')
  check(readSetting(db, 'pet.window.x') === '123', '恢复默认没有动窗口位置（pet.window.x 还在）', String(readSetting(db, 'pet.window.x')))

  console.log('\n[12] 点桌宠进聊天（DP-06）：角色来自设置、会话复用、角色丢了如实报错')
  resetPetSettings(db)
  const target1 = resolvePetChatTarget(db)
  check(target1.ok === true, '默认角色能解析出聊天目标', JSON.stringify(target1.ok ? target1.characterName : target1.error))
  if (target1.ok) {
    check(target1.characterName === '千早爱音', '默认角色是千早爱音（来自 pet.character=anon 对应的库记录）', target1.characterName)
    check(target1.created === true, '第一次点：新建会话', String(target1.created))

    const again = resolvePetChatTarget(db)
    check(again.ok && again.session.id === target1.session.id, '再点一次：还是同一条会话（不重复新建）', JSON.stringify(again.ok ? again.session.id : again.error))
    check(again.ok && again.created === false, '第二次 created=false')
  }

  writePetSettings(db, { character: 'sakiko' })
  const target2 = resolvePetChatTarget(db)
  check(target2.ok === true, '换角色后仍能解析', JSON.stringify(target2.ok ? target2.characterName : target2.error))
  if (target2.ok) {
    check(target2.characterName === '丰川祥子', '桌宠跟着设置换成祥子（没有硬编码爱音）', target2.characterName)
    check(target1.ok && target2.session.characterId !== target1.session.characterId, '两个角色的会话互不串台')
  }

  // 模拟"角色被删了"：直接把 sakiko 从库里删掉，再点
  db.prepare("DELETE FROM characters WHERE slug = 'sakiko'").run()
  const broken = resolvePetChatTarget(db)
  check(broken.ok === false && String(broken.error).includes('找不到'), '角色不在了 → 如实报错（不是静默开个空会话）', JSON.stringify(broken))

  console.log('\n[13] 桌面陪伴（DP-07）：默认关着、间隔可调、文案分角色')
  resetPetSettings(db)
  const companion0 = readPetSettings(db)
  check(companion0.companionEnabled === false, '默认**不打开**陪伴提醒（不打扰）', String(companion0.companionEnabled))
  check(companion0.sitMinutes === 50 && companion0.waterMinutes === 45, '默认 50 / 45 分钟', `${companion0.sitMinutes}/${companion0.waterMinutes}`)

  const companion1 = writePetSettings(db, { companionEnabled: true, sitMinutes: 5, waterMinutes: 999 })
  check(companion1.companionEnabled === true, '能打开')
  check(companion1.sitMinutes === 20, '久坐间隔 5 被夹到下限 20', String(companion1.sitMinutes))
  check(companion1.waterMinutes === 180, '喝水间隔 999 被夹到上限 180', String(companion1.waterMinutes))
  check(readPetSettings(db).sitMinutes === 20, '重新读出来仍是 20（真落库）')

  const anonSit = reminderMessage('sit', 'anon')
  const sakikoSit = reminderMessage('sit', 'sakiko')
  check(anonSit.text !== sakikoSit.text, '爱音与祥子的提醒文案不同（口吻可区分）', `${anonSit.text.slice(0, 8)} / ${sakikoSit.text.slice(0, 8)}`)
  check(anonSit.label === '提醒' && sakikoSit.label === '提醒', '两条都标成「提醒」而不是台词')

  check(
    isReminderDue({ now: 50 * 60000, lastAt: null, startedAt: 0, intervalMs: 50 * 60000 }) === true,
    '到点判定正确'
  )
  check(
    isReminderDue({ now: 10 * 60000, lastAt: null, startedAt: 0, intervalMs: 50 * 60000 }) === false,
    '没到点不提醒'
  )

  console.log('\n[14] AI 工作台（P5-T01/T02）：装没装与跑没跑分开、四种状态都有话说')
  const options14 = { platform: 'win32', env: { LOCALAPPDATA: 'C:\\L', ProgramFiles: 'C:\\PF' } }
  const candidates14 = candidateInstallPaths(options14)
  check(candidates14.length > 0, '有候选安装路径可查', String(candidates14.length))
  const found14 = detectComfyUiInstallation({ ...options14, exists: (path) => path === candidates14[0] })
  check(found14.installed === true && found14.path === candidates14[0], '命中第一个存在的路径就认定"装了"', JSON.stringify(found14.path))
  const missing14 = detectComfyUiInstallation({ ...options14, exists: () => false })
  check(missing14.installed === false && missing14.path === null, '一个都不存在 → 没装')
  check(missing14.checked.length === candidates14.length, '检查过哪些路径要能说清', String(missing14.checked.length))

  // 装了但没启动：state=not-running，但 installed=true（不许混为一谈）
  const probe14 = toWorkbenchProbe(
    { state: 'not-running', detail: '连不上 127.0.0.1:8188', latencyMs: 31, version: null, devices: null, baseUrl: 'http://127.0.0.1:8188' },
    true,
    candidates14[0]
  )
  check(probe14.state === 'not-running' && probe14.installed === true, '装了但没启动：状态是 not-running 且 installed=true', JSON.stringify({ s: probe14.state, i: probe14.installed }))
  check(probe14.endpoint === 'http://127.0.0.1:8188', '回给界面的地址正确', probe14.endpoint)

  console.log('\n[15] 出图任务（P5-T05）：真发一次 /prompt，再查 /history 拿到输出')
  const mockComfy = http.createServer((req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'POST' && req.url === '/prompt') {
      let body = ''
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        let hasPrompt = false
        try {
          hasPrompt = typeof JSON.parse(body).prompt === 'object'
        } catch {
          hasPrompt = false
        }
        if (!hasPrompt) return send(400, { error: 'no prompt' })
        return send(200, { prompt_id: 'mock-prompt-1', number: 0 })
      })
      return
    }
    if (req.method === 'GET' && req.url === '/system_stats') {
      return send(200, {
        system: { os: 'nt', comfyui_version: '0.3.40' },
        devices: [
          {
            name: 'NVIDIA RTX 3060',
            type: 'cuda',
            vram_total: 12 * 1024 * 1024 * 1024,
            vram_free: 6 * 1024 * 1024 * 1024
          }
        ]
      })
    }
    if (req.method === 'GET' && req.url === '/history/mock-prompt-1') {
      return send(200, {
        'mock-prompt-1': {
          status: { completed: true, status_str: 'success' },
          outputs: { '9': { images: [{ filename: 'out-0001.png', subfolder: '', type: 'output' }] } }
        }
      })
    }
    return send(404, { error: 'not found' })
  })
  await new Promise((resolve) => mockComfy.listen(18992, '127.0.0.1', resolve))
  const client15 = createComfyClient({
    transport: defaultTransport,
    baseUrl: 'http://127.0.0.1:18992',
    timeoutMs: 5000
  })
  const submitted15 = await client15.submit({ '3': { class_type: 'KSampler', inputs: {} } })
  check(submitted15.ok === true, '提交成功（假服务端收到了 /prompt）', submitted15.ok ? submitted15.value.promptId : submitted15.error.message)
  check(submitted15.ok && submitted15.value.promptId === 'mock-prompt-1', '拿到任务号')
  const history15 = await client15.history('mock-prompt-1')
  check(history15.ok === true, '查状态成功')
  check(history15.ok && history15.value.status === 'completed', '状态是 completed', history15.ok ? history15.value.status : '')
  check(history15.ok && history15.value.outputs.includes('out-0001.png'), '输出里有文件名', history15.ok ? JSON.stringify(history15.value.outputs) : '')
  // P5-T06：/system_stats 里的设备明细（显存字节 → MB）与档位
  const stats15 = await client15.systemStats()
  check(stats15.ok === true, '读到 /system_stats', stats15.ok ? '' : stats15.error.message)
  check(stats15.ok && stats15.value.deviceList.length === 1, '设备明细 1 条', stats15.ok ? String(stats15.value.deviceList.length) : '')
  check(
    stats15.ok && stats15.value.deviceList[0].vramTotalMb === 12288,
    '显存字节被换成 MB（12GB → 12288）',
    stats15.ok ? String(stats15.value.deviceList[0].vramTotalMb) : ''
  )
  check(
    stats15.ok && gpuTier(stats15.value.deviceList) === 'high',
    '挡位判定为 high',
    stats15.ok ? gpuTier(stats15.value.deviceList) : ''
  )

  await new Promise((resolve) => mockComfy.close(resolve))

  db.close()
  console.log(`\n结论：通过 ${pass} 项，失败 ${fail} 项`)
  app.exit(fail === 0 ? 0 : 1)
}).catch((err) => {
  console.error('探针崩了：', err)
  app.exit(2)
})

try {
  buildHarness()
} catch (err) {
  console.error('打不开探针入口（esbuild 失败）：', err)
  app.exit(2)
}
