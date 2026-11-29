import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MIN_DURATION_MS,
  cleanText,
  classifyStyle,
  decodeSubtitle,
  detectFormat,
  mergeCues,
  parseAss,
  parseSrt,
  parseSubtitle,
  parseTimestamp
} from '../parse'
import { guessEpisode, guessEpisodeNo, guessSeries } from '../episode'

/**
 * 字幕导入的自检（P3-T01）。
 *
 * 规则是照 `mygo/src/normalize.py` 搬过来的（Python 侧是真相源），所以这里钉的就是
 * "两边行为一致"这件事：标签必须剥干净、样式必须按名过滤、断句要合并、编码要认得出。
 *
 * 编码样本是**真 GBK / Big5 字节**（base64 嵌在这里），不是"假装测过了"：
 *   GBK 那份是「春日影 真好听 / 一起当迷路的孩子吧」，
 *   Big5 那份是繁体「春日影 真好聽」。
 */

/** 真 GBK（gb18030）字节的 SRT */
const GBK_SRT = Buffer.from(
  'MQowMDowMDowMSwwMDAgLS0+IDAwOjAwOjAyLDUwMAq0usjV07Ag1ea6w8z9CgoyCjAwOjAwOjAzLDAwMCAtLT4gMDA6MDA6MDQsMDAwCtK7xvC1scPUwre1xLqi19OwyQo=',
  'base64'
)
/** 真 Big5 字节的 SRT（只有一句） */
const BIG5_SRT = Buffer.from('MQowMDowMDowMSwwMDAgLS0+IDAwOjAwOjAyLDUwMAqsS6TpvHYgr3WmbsWlCgo=', 'base64')

const ASS_SAMPLE = [
  '[Script Info]',
  'Title: 样例',
  'ScriptType: v4.00+',
  '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize',
  'Style: Default,Arial,20',
  'Style: OP,Arial,20',
  '',
  '[Events]',
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  'Dialogue: 0,0:00:01.00,0:00:03.50,Default,,0,0,0,,{\\pos(320,240)}春日影，真好听',
  'Dialogue: 0,0:00:03.60,0:00:05.00,Default,,0,0,0,,一起当迷路的孩子吧\\N（第二行）',
  'Dialogue: 0,0:00:05.10,0:00:06.00,OP,,0,0,0,,这就是我的歌',
  'Comment: 0,0:00:06.10,0:00:07.00,Default,,0,0,0,,特效占位',
  'Dialogue: 0,0:00:07.00,0:00:09.00,Sign,,0,0,0,,羽丘女子学园'
].join('\n')

test('时间轴：ASS 的百分秒与 SRT 的毫秒都要认', () => {
  assert.equal(parseTimestamp('00:00:01,500'), 1500)
  assert.equal(parseTimestamp('0:00:01.50'), 1500, 'ASS 的 .50 是 500ms，不是 50ms')
  assert.equal(parseTimestamp('01:02:03,004'), 3_723_004)
  assert.equal(parseTimestamp('乱写'), null)
  assert.equal(parseTimestamp('00:99:00,000'), null, '分钟 > 59 要判非法')
})

test('SRT：按空行切块、缺序号也能解析、缺正文的块要计入 bad', () => {
  const srt = [
    '1',
    '00:00:01,000 --> 00:00:02,000',
    '第一句',
    '',
    '00:00:03,000 --> 00:00:04,000',
    '第二句（没有序号）',
    '',
    '5',
    '00:00:05,000 --> 00:00:06,000'
  ].join('\n')
  const { cues, bad } = parseSrt(srt)
  assert.equal(cues.length, 2)
  assert.equal(cues[0].text, '第一句')
  assert.equal(cues[1].text, '第二句（没有序号）')
  assert.equal(bad, 1, '只有时间轴没有正文的那一块要算坏块')
})

test('ASS：按 Format 的列序取字段，Text 里的逗号不能被切断', () => {
  const { cues, comments, styles } = parseAss(ASS_SAMPLE)
  const dialogue = cues.filter((cue) => cue.style === 'Default')
  assert.equal(dialogue.length, 2)
  assert.equal(dialogue[0].text, '{\\pos(320,240)}春日影，真好听', '解析阶段先不动文本（清洗是下一步）')
  assert.equal(comments, 1, 'Comment 行要记数')
  assert.deepEqual(
    styles.map((item) => `${item.style}:${item.count}`).sort(),
    ['Default:3', 'OP:1', 'Sign:1'],
    '每个样式名各有多少条，要能摊给用户看（Comment 行也计数，它的去向是 skip）'
  )
})

test('清洗：ASS 覆盖标签剥干净、\\N 变换行、\\h 变空格、空白压缩', () => {
  assert.equal(cleanText('{\\pos(320,240)}春日影'), '春日影')
  assert.equal(cleanText('{\\fad(200,300)}一起当迷路的孩子吧'), '一起当迷路的孩子吧')
  assert.equal(cleanText('第一行\\N第二行'), '第一行\n第二行')
  assert.equal(cleanText('a\\hb'), 'a b', '\\h 是不换行空格')
  assert.equal(cleanText('  很多   空格   '), '很多 空格')
  assert.equal(cleanText('{\\i1}'), '', '只有标签的一行清洗后是空')
  assert.equal(/\{\\|\\pos|\\fad|\\N/.test(cleanText('{\\pos(1,2)}x\\Ny')), false, '不能有标签残留')
})

test('样式判定：OP/ED/歌词丢弃，Sign/标题算画面文字，其余算台词', () => {
  assert.equal(classifyStyle('OP'), 'skip')
  assert.equal(classifyStyle('ED'), 'skip')
  assert.equal(classifyStyle('Lyrics-CN'), 'skip')
  assert.equal(classifyStyle('片尾曲'), 'skip')
  assert.equal(classifyStyle('Sign'), 'sign')
  assert.equal(classifyStyle('标题'), 'sign')
  assert.equal(classifyStyle('Default'), 'dialogue')
  assert.equal(classifyStyle(''), 'dialogue')
})

test('合并不该把两句不相干的话粘一起：间隔超过 400ms 就分开', () => {
  const merged = mergeCues(
    [
      { startMs: 0, endMs: 1000, text: '春日影', style: '', kind: 'dialogue' },
      { startMs: 1200, endMs: 2000, text: '真好听', style: '', kind: 'dialogue' },
      { startMs: 3000, endMs: 4000, text: '另一句', style: '', kind: 'dialogue' }
    ],
    400
  )
  assert.equal(merged.length, 2)
  assert.equal(merged[0].text, '春日影真好听', '中文之间不加空格')
  assert.equal(merged[0].endMs, 2000, '合并后结束时间取较晚的那个')
  assert.equal(merged[1].text, '另一句')
})

test('完整解析 ASS：标签没了、OP 与 Comment 掉了、Sign 默认不掉库里、断句合并成一句', () => {
  const parsed = parseSubtitle({ fileName: 'EP03.ass', buffer: Buffer.from(ASS_SAMPLE, 'utf8') })
  assert.equal(parsed.format, 'ass')
  assert.equal(parsed.encoding, 'utf-8')
  assert.deepEqual(
    parsed.cues.map((cue) => cue.text),
    ['春日影，真好听一起当迷路的孩子吧\n（第二行）'],
    'OP 与 Comment 掉了、Sign 默认也不进；两条默认样式间隔 100ms，要按断句合并成一句'
  )
  assert.equal(parsed.dropped.byStyle, 1)
  assert.equal(parsed.dropped.sign, 1)
  assert.equal(parsed.dropped.comment, 1)
  assert.equal(parsed.cues.every((cue) => !/\{\\|\}/.test(cue.text)), true, '不许有覆盖标签残留')
  assert.equal(parsed.stats.some((item) => item.style === 'OP' && item.verdict === 'skip'), true)
})

test('编码：真 GBK 与真 Big5 的字节都能认出来，不乱码', () => {
  const gbk = decodeSubtitle(GBK_SRT)
  assert.equal(gbk.encoding, 'gb18030')
  assert.ok(gbk.text.includes('春日影'), 'GBK 解出来必须是中文，不是替换字符')

  const big5 = decodeSubtitle(BIG5_SRT)
  assert.equal(big5.encoding, 'big5')
  assert.ok(big5.text.includes('春日影'))
  assert.equal(big5.text.includes('\uFFFD'), false)
})

test('编码：带 BOM 的 UTF-8 走 BOM，不猜', () => {
  const bom = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('1\n00:00:01,000 --> 00:00:02,000\n春日影\n', 'utf8')
  ])
  const decoded = decodeSubtitle(bom)
  assert.equal(decoded.encoding, 'utf-8')
  assert.ok(decoded.text.startsWith('1\n'), 'BOM 三个字节要被去掉')
})

test('格式判定：认扩展名，也认内容（扩展名不对时兜底）', () => {
  assert.equal(detectFormat('a.ass', ''), 'ass')
  assert.equal(detectFormat('a.SSRT.srt', ''), 'srt')
  assert.equal(detectFormat('没有扩展名', '[Script Info]\n[Events]\n'), 'ass')
  assert.equal(detectFormat('没有扩展名', '1\n00:00:01,000 --> 00:00:02,000\nx'), 'srt')
  assert.equal(detectFormat('a.txt', '随便一段话'), 'unknown')
})

test('太长/太短：短于 150ms 的事件要当噪声丢掉', () => {
  const short = ['[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.00,0:00:01.05,Default,,0,0,0,,一闪而过'].join('\n')
  const parsed = parseSubtitle({ fileName: 'x.ass', buffer: Buffer.from(short, 'utf8') })
  assert.equal(parsed.cues.length, 0)
  assert.equal(parsed.dropped.empty, 1)
  assert.ok(MIN_DURATION_MS >= 100)
  assert.ok(parsed.warnings.some((line) => line.includes('一条台词都不剩')), '全丢光必须有警告，不能装作成功')
})

test('认不出的格式：明确报错，不产出空库还不说话', () => {
  const parsed = parseSubtitle({ fileName: 'x.sub', buffer: Buffer.from('二进制内容', 'utf8') })
  assert.equal(parsed.format, 'unknown')
  assert.equal(parsed.cues.length, 0)
  assert.ok(parsed.warnings.some((line) => line.includes('认不出')))
})

// ---------------------------------------------------------------------------
// 季 / 集推断
// ---------------------------------------------------------------------------

test('季：文件名优先，其次看目录名；两季都认不出就报错', () => {
  assert.equal(guessSeries('D:/动漫/MyGO/[S01][03].ass').series, 'mygo')
  assert.equal(guessSeries('D:/动漫/Ave Mujica - 03.ass').series, 'avemujica')
  assert.equal(guessSeries('D:/番剧/mujica/03.ass').series, 'avemujica', '文件名没写就靠目录名')
  const unknown = guessSeries('D:/下载/03.ass')
  assert.equal(unknown.series, null)
  assert.equal(unknown.problems.length, 1)
})

test('集数：S01E03 / 第3话 / [07] / EP12 四类命名都要认，且不许把年份当集数', () => {
  assert.equal(guessEpisodeNo('D:/x/MyGO S01E03.ass').episodeNo, 3)
  assert.equal(guessEpisodeNo('D:/x/MyGO 第03话.ass').episodeNo, 3)
  assert.equal(guessEpisodeNo('D:/x/[MyGO][07].ass').episodeNo, 7)
  assert.equal(guessEpisodeNo('D:/x/MyGO EP12.ass').episodeNo, 12)
  assert.equal(guessEpisodeNo('D:/x/MyGO - 05 - 春日影.ass').episodeNo, 5)
  assert.equal(guessEpisodeNo('D:/x/MyGO 2023.ass').episodeNo, null, '2023 超过合理集数，不能当集号')
  assert.equal(guessEpisodeNo('D:/x/MyGO.ass').episodeNo, null)
})

test('合起来：季与集缺一不可，缺了就说清楚缺哪个', () => {
  const ok = guessEpisode('D:/番剧/MyGO/BanG Dream S01E05.ass')
  assert.equal(ok.series, 'mygo')
  assert.equal(ok.episodeNo, 5)
  assert.equal(ok.problems.length, 0)
  assert.ok(ok.basis.length >= 2, '推断依据要能显示给主人核对')

  const missingSeries = guessEpisode('D:/下载/S01E05.ass')
  assert.equal(missingSeries.series, null)
  assert.equal(missingSeries.episodeNo, 5)
  assert.equal(missingSeries.problems.length, 1)

  const missingEpisode = guessEpisode('D:/番剧/MyGO/03.ass')
  assert.equal(missingEpisode.series, 'mygo')
  assert.equal(missingEpisode.episodeNo, 3)
})
