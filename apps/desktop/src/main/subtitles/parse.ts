/**
 * 字幕解析与清洗（P3-T01）
 *
 * 规则**逐条照 `mygo/src/normalize.py` 搬**（Python 侧是真相源；两边行为必须一致，
 * 改规则要同时改两处 —— 这是 P1-T02 定下的规矩，字幕导入也照办）：
 *
 *   1. ASS 覆盖标签 `{\pos(...)}` `{\fad(...)}` 之类会混进文本 → 一律剥掉；
 *   2. `\N` / `\n` 是硬/软换行，`\h` 是不换行空格 → 还原成换行与空格；
 *   3. OP / ED / 插入歌 / 歌词 / 预告这些样式**不是台词** → 按样式名过滤，但**逐条统计**，
 *      界面要能把"丢了哪些样式、各多少条"摊给主人核对（P3-T01 step 3）；
 *   4. `Comment:` 行是特效占位，不是台词 → 直接跳过（但要记进统计，不能装作文件里没有）；
 *   5. 同一句话常被拆成多条事件（分行或逐字）→ 按时间间隔合并回去；
 *   6. 老字幕组常用 GBK / Big5 → 编码自动探测并回退，**不许产出一堆乱码还当成功**。
 *
 * 本文件是纯逻辑：不 import electron、不碰数据库、不读文件（解码从 Buffer 进来）。
 * 所以单元自检能直接喂字符串与 Buffer 给它。
 */

/** 一条清洗后的字幕事件（= 将来的一行 lines） */
export interface SubtitleCue {
  startMs: number
  endMs: number
  text: string
  /** 原始样式名；SRT 没有样式，恒为空串 */
  style: string
  /** dialogue = 台词；sign = 画面文字（标题/招牌/水印），默认不入库 */
  kind: 'dialogue' | 'sign'
}

/** 按样式名判定的三类去向 */
export type StyleVerdict = 'dialogue' | 'sign' | 'skip'

/** 一个样式名的统计（界面上的"统计表"就是它） */
export interface StyleStat {
  style: string
  count: number
  verdict: StyleVerdict
}

/** 解析一份字幕得到的全部东西 */
export interface ParsedSubtitle {
  /** 实际用的编码（utf-8 / gb18030 / big5 / shift_jis） */
  encoding: string
  /** 文件格式（ass / srt / unknown） */
  format: 'ass' | 'srt' | 'unknown'
  /** 清洗 + 合并后**要入库**的台词 */
  cues: SubtitleCue[]
  /** 按样式名的统计（含被丢掉的），界面直接画表 */
  stats: StyleStat[]
  /** 各类被丢掉的条数（给"为什么只剩这么点"一个交代） */
  dropped: {
    /** 样式名命中 OP/ED/歌词等 */
    byStyle: number
    /** 画面文字（sign），默认不入库 */
    sign: number
    /** 太短（< minDurationMs）或清洗后为空 */
    empty: number
    /** Comment 行 */
    comment: number
  }
  /** 需要主人知道的事（编码回退、格式不认、图形字幕等），空数组 = 没有 */
  warnings: string[]
}

/** 最短台词时长：太短的当噪声（与 Python 侧 min_duration_ms 一致） */
export const MIN_DURATION_MS = 150
/** 合并断句的时间间隔（与 Python 侧 gap_ms 一致） */
export const MERGE_GAP_MS = 400

const TAG_RE = /\{[^}]*\}/g
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/

/** 这些样式名下的行不是台词（照抄 Python 侧的 SKIP_PATTERNS） */
const SKIP_PATTERNS: RegExp[] = [
  /\bop\b/i,
  /\bed\b/i,
  /opening/i,
  /ending/i,
  /lyric/i,
  /kara/i,
  /karaoke/i,
  /staff/i,
  /preview/i,
  /next.?ep/i,
  /\bsong\b/i,
  /主题曲/,
  /片头/,
  /片尾/,
  /插曲/,
  /插入歌/,
  /歌詞/,
  /歌词/,
  /预告/,
  /次回/
]

/** 这些样式名是画面文字（标题、招牌、字幕组水印），默认丢弃但可以保留（照抄 SIGN_PATTERNS） */
const SIGN_PATTERNS: RegExp[] = [
  /sign/i,
  /notice/i,
  /note/i,
  /logo/i,
  /banner/i,
  /title/i,
  /标题/,
  /水印/,
  /字幕组/,
  /公告/
]

/** 剥 ASS 标签、还原换行、压缩空白（与 clean_text 逐条对应） */
export function cleanText(input: string): string {
  let text = input.replace(TAG_RE, '')
  text = text.replace(/\\h/g, ' ')
  text = text.replace(/\\[Nn]/g, '\n')
  text = text.replace(/\u00a0/g, ' ').replace(/\u3000/g, ' ')
  const lines = text.split('\n').map((line) => line.replace(/\s+/g, ' ').trim())
  return lines.filter((line) => line !== '').join('\n').trim()
}

/** 按样式名判断去向（与 classify() 一致） */
export function classifyStyle(style: string): StyleVerdict {
  const name = style || ''
  for (const pattern of SKIP_PATTERNS) {
    if (pattern.test(name)) return 'skip'
  }
  for (const pattern of SIGN_PATTERNS) {
    if (pattern.test(name)) return 'sign'
  }
  return 'dialogue'
}

/** 中文之间不加空格，拉丁文字之间加空格（与 _join 一致） */
function joinText(a: string, b: string): string {
  if (CJK_RE.test(a) || CJK_RE.test(b)) return a + b
  return `${a} ${b}`
}

/** 把同一句话被拆开的多条事件按间隔合并回去（与 merge_cues 一致） */
export function mergeCues(cues: SubtitleCue[], gapMs = MERGE_GAP_MS): SubtitleCue[] {
  const out: SubtitleCue[] = []
  for (const cue of cues) {
    const last = out[out.length - 1]
    if (last && last.kind === cue.kind && cue.startMs - last.endMs >= 0 && cue.startMs - last.endMs <= gapMs) {
      last.text = joinText(last.text, cue.text)
      last.endMs = Math.max(last.endMs, cue.endMs)
    } else {
      out.push({ ...cue })
    }
  }
  return out
}

/** `00:01:02,500` / `0:00:01.50`（ASS 是百分秒）→ 毫秒 */
export function parseTimestamp(raw: string): number | null {
  const text = raw.trim().replace(',', '.')
  const match = /^(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/.exec(text)
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  const seconds = Number(match[3])
  if (minutes > 59 || seconds > 59) return null
  const fraction = match[4] ?? ''
  // ASS 的百分秒（.50 = 500ms）；SRT 的毫秒（,500 = 500ms）—— 按位数补零统一
  const millis = fraction === '' ? 0 : Number(fraction.padEnd(3, '0').slice(0, 3))
  return hours * 3_600_000 + minutes * 60_000 + seconds * 1_000 + millis
}

// ---------------------------------------------------------------------------
// 编码探测
// ---------------------------------------------------------------------------

/** 要尝试的编码顺序：先 UTF-8（最常见），再中文圈老字幕的 GB18030 / Big5，最后日文 Shift_JIS */
const ENCODINGS = ['utf-8', 'gb18030', 'big5', 'shift_jis'] as const

/** U+FFFD（替换字符）说明这段解码是错的 —— 用它当"这个编码不对"的判据 */
const REPLACEMENT = '\uFFFD'

/**
 * 解码一份字幕。
 *
 * 判据不是"能不能解码"（TextDecoder 对错误字节会给替换字符而不是抛异常），
 * 而是**替换字符有多少**：UTF-8 严格解码失败就直接换下一个；
 * 非 UTF-8 的编码都能解出东西，所以比"替换字符少"。
 */
export function decodeSubtitle(buffer: Buffer | Uint8Array): { text: string; encoding: string } {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)

  // 有 BOM 就照 BOM 来，不猜
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8' }
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be' }
  }

  // UTF-8 严格解码：成功就是它（最可信）
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' }
  } catch {
    // 落下去试别的
  }

  /*
   * GBK 与 Big5 的字节区间大面积重叠，两边的解码器**都不会报错** ——
   * 只按"谁先不抛异常"来选，Big5 文件会被 GB18030 解成一片生僻字（P3-T01 要求"三种编码都能导入"，
   * 那就是乱码）。所以这里改成**按解出来的文字打分**：常用汉字/假名多的赢，替换字符与控制字符扣分。
   * 这个启发式不完美，但它把"常见字幕"这一类的误判压到了可接受范围；
   * 真判错时界面上会显示实际用的编码，主人能看到并反馈。
   */
  let best: { text: string; encoding: string; score: number } | null = null
  for (const encoding of ENCODINGS) {
    if (encoding === 'utf-8') continue
    let decoded: string
    try {
      decoded = new TextDecoder(encoding).decode(bytes)
    } catch {
      continue
    }
    const score = scoreDecoded(decoded)
    if (best === null || score > best.score) best = { text: decoded, encoding, score }
  }
  if (best) return { text: best.text, encoding: best.encoding }
  // 全都试不通：退回 UTF-8 并如实带上替换字符（解析层会给出警告）
  return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'utf-8' }
}

/**
 * 常用汉字 + 假名（用于编码打分）。
 *
 * 不追求齐全：只收"字幕里几乎一定会出现"的高频字，再加上繁体里高频的对应写法
 * （說/說/聽/這/學/園/當/來/時/會/為/個/們/麼/樣/過/還/開/關/電/話/誰/嗎/呢/著/讓/從/對/實/現/發/經/歷/歡/樂/聲/響）。
 * 判错的代价只是选了另一个编码，而选错的代价是整份乱码 —— 所以宁可用这种土办法。
 */
const COMMON_HANZI = new Set(
  (
    '的一是不了在人有我他这這个個们們中来到來上大为為和国國地到以说說时時要就出会會可也你对對生能而子那得于於着著下自之年过過发發后後作里裡用道行所然家种種事成方多经經么麼去法学學如都同现現当當没沒动動面起看定天分还還进進好小部其些主样樣理心她本前开開但因只从從想实實日军軍者意无無力它与與长長把机機十民第公此已工使情明性知全三又关關点點正业業外将將两兩高间間由问問很最重并並物手应應战戰向头頭文体體政美相见見被利什二等产產或新己制身果加西斯月话話合回特代内內信表化老给給世位次度门門任常先海通教儿兒原东東声聲提立及比员員解水名真论論处處走义義各入几幾口认認条條平系气氣题題活尔爾更别別打女变變四神总總何电電数數安少报報才结結反受目太量再感建务務做接必场場件计計管期市直德资資命山金指克许許统統区區保至队隊形社便空决決治展马馬科司五基眼书書非则則听聽白却卻界达達光放强強即像难難且权權思王象完设設式色路记記南品住告类類求据據程北边邊死张張该該交规規万萬取拉格望觉覺术術领領共确確传傳师師观觀清今切院让讓识識候带帶导導争爭运運笑飞飛风風步改收根干造言联聯持组組每济濟车車亲親极極林服快办辦议議往元英士证證近失转轉夫令准布始怎呢存未远遠叫台單单影剧劇集台词詞幕声畫播季番かきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをんアイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワンー'
  ).replace(/\s/g, '')
)

/** 给一段解码结果打分：常用字加分、替换字符/控制字符扣分 */
function scoreDecoded(text: string): number {
  let score = 0
  for (const char of text) {
    if (char === REPLACEMENT) {
      score -= 100
      continue
    }
    const code = char.codePointAt(0) ?? 0
    if (code < 0x20 && char !== '\n' && char !== '\r' && char !== '\t') {
      score -= 20
      continue
    }
    if (code < 0x80) {
      // ASCII（时间轴、序号、格式字段）任何解码都对，不加分也不扣分
      score += 1
      continue
    }
    if (COMMON_HANZI.has(char)) {
      score += 8
      continue
    }
    if (code >= 0x3040 && code <= 0x30ff) {
      score += 4
      continue
    }
    if (code >= 0x4e00 && code <= 0x9fff) {
      // 生僻汉字：可能是对的（人名、方言），但不给加分
      score += 0
      continue
    }
    score -= 1
  }
  return score
}

function countOf(text: string, needle: string): number {
  let count = 0
  let index = text.indexOf(needle)
  while (index !== -1) {
    count += 1
    index = text.indexOf(needle, index + needle.length)
  }
  return count
}

// ---------------------------------------------------------------------------
// SRT
// ---------------------------------------------------------------------------

/** `00:00:01,000 --> 00:00:03,000`（m 标志：能在整份文本里找，标题行也能认） */
const SRT_TIME_RE = /^(\d+:\d{1,2}:\d{1,2}[,.]\d{1,3})\s*-->\s*(\d+:\d{1,2}:\d{1,2}[,.]\d{1,3})/m

/** 解析 SRT：按空行切块，块内第一行是序号（可缺），第二行是时间轴，剩下是正文 */
export function parseSrt(text: string): { cues: SubtitleCue[]; bad: number } {
  const normalized = text.replace(/\r\n?/g, '\n')
  const blocks = normalized.split(/\n{2,}/)
  const cues: SubtitleCue[] = []
  let bad = 0
  for (const block of blocks) {
    const lines = block.split('\n')
    const timeIndex = lines.findIndex((line) => SRT_TIME_RE.test(line.trim()))
    if (timeIndex === -1) {
      if (block.trim() !== '') bad += 1
      continue
    }
    const match = SRT_TIME_RE.exec(lines[timeIndex].trim())
    if (!match) {
      bad += 1
      continue
    }
    const startMs = parseTimestamp(match[1])
    const endMs = parseTimestamp(match[2])
    const body = lines
      .slice(timeIndex + 1)
      .join('\n')
      .trim()
    if (startMs === null || endMs === null || body === '') {
      bad += 1
      continue
    }
    cues.push({ startMs, endMs, text: body, style: '', kind: 'dialogue' })
  }
  return { cues, bad }
}

// ---------------------------------------------------------------------------
// ASS / SSA
// ---------------------------------------------------------------------------

/** 解析 ASS/SSA：只认 [Events] 段；Format 行的列序按文件实际写的来，不写死下标 */
export function parseAss(text: string): { cues: SubtitleCue[]; bad: number; comments: number; styles: StyleStat[] } {
  const normalized = text.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  let inEvents = false
  let format: string[] = []
  const cues: SubtitleCue[] = []
  const styleCount = new Map<string, number>()
  let bad = 0
  let comments = 0

  const countStyle = (style: string): void => {
    styleCount.set(style, (styleCount.get(style) ?? 0) + 1)
  }

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line === '') continue
    if (line.startsWith('[')) {
      inEvents = /^\[events\]$/i.test(line)
      continue
    }
    if (!inEvents) continue

    if (/^format\s*:/i.test(line)) {
      format = line
        .slice(line.indexOf(':') + 1)
        .split(',')
        .map((part) => part.trim().toLowerCase())
      continue
    }
    if (/^(dialogue|comment)\s*:/i.test(line)) {
      const isComment = /^comment\s*:/i.test(line)
      // 前 9 列按 Format 顺序切，剩下一律是 Text（Text 里可以再有逗号）
      const body = line.slice(line.indexOf(':') + 1)
      const columns = splitAssColumns(body)
      const pick = (name: string): string => {
        const index = format.indexOf(name)
        return index >= 0 && index < columns.length ? columns[index] : ''
      }
      const style = pick('style')
      countStyle(style === '' ? '(无样式)' : style)
      if (isComment) {
        comments += 1
        continue
      }
      const startMs = parseTimestamp(pick('start'))
      const endMs = parseTimestamp(pick('end'))
      const textColumn = format.indexOf('text') >= 0 ? columns.slice(format.indexOf('text')).join(',') : columns[columns.length - 1] ?? ''
      if (startMs === null || endMs === null) {
        bad += 1
        continue
      }
      cues.push({ startMs, endMs, text: textColumn, style, kind: 'dialogue' })
      continue
    }
  }

  const styles: StyleStat[] = [...styleCount.entries()].map(([style, count]) => ({
    style,
    count,
    verdict: classifyStyle(style)
  }))
  return { cues, bad, comments, styles }
}

/** 按 ASS 的规矩切列：前 9 列各占一个，第 10 列（Text）含剩余全部逗号 */
function splitAssColumns(body: string): string[] {
  const columns: string[] = []
  let rest = body
  for (let i = 0; i < 9; i += 1) {
    const index = rest.indexOf(',')
    if (index === -1) {
      columns.push(rest.trim())
      rest = ''
      break
    }
    columns.push(rest.slice(0, index).trim())
    rest = rest.slice(index + 1)
  }
  columns.push(rest)
  return columns
}

// ---------------------------------------------------------------------------
// 总入口
// ---------------------------------------------------------------------------

/** 判断格式：看扩展名太不可靠，再看内容特征 */
export function detectFormat(fileName: string, text: string): 'ass' | 'srt' | 'unknown' {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.ass') || lower.endsWith('.ssa')) return 'ass'
  if (lower.endsWith('.srt')) return 'srt'
  if (/\[script info\]|\[events\]/i.test(text)) return 'ass'
  if (SRT_TIME_RE.test(text)) return 'srt'
  return 'unknown'
}

/**
 * 解析一份字幕文件（**只有解析与统计，不写库**）。
 *
 * 图形字幕（hdmv_pgs / dvd_subtitle）与硬字幕根本不会走到这里 ——
 * 调用方应该在这之前就按扩展名把它们拦下来并明确报告（P3-T01 notes）。
 */
export function parseSubtitle(options: {
  fileName: string
  buffer: Buffer | Uint8Array
  /** 是否保留画面文字（sign）；默认 false，与 Python 侧一致 */
  keepSigns?: boolean
}): ParsedSubtitle {
  const { text, encoding } = decodeSubtitle(options.buffer)
  const format = detectFormat(options.fileName, text)
  const warnings: string[] = []
  if (countOf(text, REPLACEMENT) > 0) {
    warnings.push(`按 ${encoding} 解码后仍有替换字符（U+FFFD），文件可能不是这几种编码，请人工看一眼结果`)
  }
  if (format === 'unknown') {
    return {
      encoding,
      format,
      cues: [],
      stats: [],
      dropped: { byStyle: 0, sign: 0, empty: 0, comment: 0 },
      warnings: [...warnings, '认不出这是 ASS 还是 SRT：既没有 [Events] 段，也没有 SRT 时间轴。请确认文件没选错']
    }
  }

  // 两种格式各走各的解析器；下面的清洗规则对两者是同一套
  const assResult = format === 'ass' ? parseAss(text) : null
  const srtResult = format === 'srt' ? parseSrt(text) : null
  const rawCues: SubtitleCue[] = assResult ? assResult.cues : (srtResult?.cues ?? [])
  const badCount = assResult ? assResult.bad : (srtResult?.bad ?? 0)
  const commentCount = assResult ? assResult.comments : 0

  const statMap = new Map<string, StyleStat>()
  if (assResult) {
    for (const item of assResult.styles) statMap.set(item.style, item)
  } else {
    // SRT 没有样式：统一记一条「(无样式)」，让统计表在有/无样式两种文件下都说得通
    statMap.set('(无样式)', { style: '(无样式)', count: rawCues.length, verdict: 'dialogue' })
  }

  let byStyle = 0
  let sign = 0
  let empty = 0
  const kept: SubtitleCue[] = []
  for (const cue of rawCues) {
    const verdict = classifyStyle(cue.style)
    if (verdict === 'skip') {
      byStyle += 1
      continue
    }
    if (verdict === 'sign' && !options.keepSigns) {
      sign += 1
      continue
    }
    const cleaned = cleanText(cue.text)
    if (cleaned === '' || cue.endMs - cue.startMs < MIN_DURATION_MS) {
      empty += 1
      continue
    }
    kept.push({
      startMs: cue.startMs,
      endMs: cue.endMs,
      text: cleaned,
      style: cue.style,
      kind: verdict === 'sign' ? 'sign' : 'dialogue'
    })
  }

  kept.sort((a, b) => (a.startMs === b.startMs ? a.endMs - b.endMs : a.startMs - b.startMs))
  const merged = mergeCues(kept)

  if (badCount > 0) warnings.push(`有 ${badCount} 段因为时间轴或正文缺失被跳过`)
  if (merged.length === 0) warnings.push('这份字幕清洗完一条台词都不剩 —— 要么整份都是 OP/ED 样式，要么格式不标准')

  return {
    encoding,
    format,
    cues: merged,
    stats: [...statMap.values()].sort((a, b) => b.count - a.count),
    dropped: { byStyle, sign, empty, comment: commentCount },
    warnings
  }
}
