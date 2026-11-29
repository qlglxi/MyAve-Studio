/**
 * 台词检索的跨进程契约（P3-T02 界面半）
 *
 * 这里只放**纯逻辑**：请求 / 响应的类型、参数校验、时间轴与季名的显示换算。
 * 不 import electron、不碰 better-sqlite3、不碰库文件路径 ——
 * 所以主进程、preload、渲染层和单元自检都能直接引用同一份。
 *
 * 为什么校验放在这里而不是只写进主进程：
 *   渲染层递过来的东西一律当成**不可信输入**，主进程必须再验一遍；
 *   规则放共享层，单元自检能直接调用，界面也能用同一份常量提示「最多 200 字」。
 *
 * 边界（照 P2-T02 / P3-T02 的规矩）：
 *   · 条件对象里只有关键词、季 / 集 / 角色筛选、分页两数；
 *   · 没有 SQL 字符串、没有表名、没有文件路径、没有排序表达式 ——
 *     渲染层表达不了这些，主进程也不可能从这边收到；
 *   · 未知字段一概丢掉（只取下面明确列出的几个），不跟着透传。
 */

/** 关键词长度上限（按字符数算，不是字节；200 个汉字足够一句台词了） */
export const LINE_QUERY_MAX_LENGTH = 200

/** 每页默认条数 / 最多条数（与 main/data/lines.ts 的 DEFAULT_LIMIT / MAX_LIMIT 一致） */
export const LINE_SEARCH_DEFAULT_LIMIT = 20
export const LINE_SEARCH_MAX_LIMIT = 200

/**
 * 季的白名单：就是 episodes.series 实际存的两个值
 * （db/schema.sql 的 CHECK 与 db/seed/episodes.json 都是 mygo / avemujica）。
 * **不是** S1 / S2 —— 界面上可以把它们显示成「S1 · MyGO!!!!!」，但传下去的值必须是这两个。
 */
export const LINES_SERIES = ['mygo', 'avemujica'] as const

/** 季的取值（只可能是 mygo 或 avemujica） */
export type LineSeries = (typeof LINES_SERIES)[number]

/** 季在界面上的写法（给筛选下拉与结果条目标题用；值本身不翻译） */
export const LINE_SERIES_LABELS: Record<LineSeries, string> = {
  mygo: 'S1 · MyGO!!!!!',
  avemujica: 'S2 · Ave Mujica'
}

/** 检索模式：fts = 走全文索引；like = 降级子串匹配；empty = 空查询 */
export type LineSearchMode = 'fts' | 'like' | 'empty'

/**
 * 渲染层能表达的全部检索条件（preload 方法只收这一个对象）。
 * 三个筛选字段都允许不传或传 null —— 表示「不限」。
 */
export interface LineSearchRequest {
  /** 要搜的词；按空白切成多个词，词之间是「都要有」 */
  query: string
  /** 季筛选：mygo / avemujica；null 或不传 = 全部 */
  series?: LineSeries | null
  /** 集数筛选：1 起的正整数；null 或不传 = 全部 */
  episodeNo?: number | null
  /** 角色筛选：characters.id；null 或不传 = 全部 */
  characterId?: number | null
  /** 每页条数 1~200；不传 = 20 */
  limit?: number
  /** 从第几条开始（0 起）；不传 = 0 */
  offset?: number
}

/** 校验通过后的条件：缺省值已补齐、关键词已去两端空白（主进程只拿这个去查） */
export interface NormalizedLineSearchRequest {
  query: string
  series: LineSeries | null
  episodeNo: number | null
  characterId: number | null
  limit: number
  offset: number
}

/** 一条命中（与 main/data/lines.ts 的 LineSearchItem 同形；那边是查库的实现，这边是过 IPC 的契约） */
export interface LineSearchHit {
  id: number
  extId: string | null
  startMs: number | null
  endMs: number | null
  midMs: number | null
  durationMs: number | null
  /** 中帧截图相对路径；可能为空（还没抽帧），界面**不许**拿它当图片地址渲染 */
  shot: string | null
  text: string
  alt: string | null
  kind: string | null
  speaker: string | null
  series: string | null
  episodeNo: number | null
  episodeTitle: string | null
  characterSlug: string | null
  characterName: string | null
  /** 正文里的命中区间 [[start, end], ...]（已合并重叠） */
  spans: Array<[number, number]>
  /** 另一语言轨上的命中区间 */
  altSpans: Array<[number, number]>
  /** 展示用片段（命中词前后各留一段） */
  snippet: string
  /** 相关度（bm25 取负）；不按相关度排序时恒为 0 */
  score: number
}

/** 一次检索的结果体（IPC 成功分支里的 result） */
export interface LineSearchPayload {
  query: string
  mode: LineSearchMode
  /** 命中总数；totalCapped 为 true 时它只是"数到上限就停"的值，不是精确值 */
  total: number
  /** true = 上面的 total 是封顶值（界面必须写"至少 N 条"，不许说成精确值） */
  totalCapped: boolean
  /** 这次查询在数据层花了多少毫秒 */
  elapsedMs: number
  /** 非 null 表示降级过 / FTS 出错后回退，原因原文（界面如实显示，别吞掉） */
  warning: string | null
  items: LineSearchHit[]
}

/** 一条通道的返回：成功带结果体，失败带给人看的原因（不崩、不吞） */
export type LineSearchResult = { ok: true; result: LineSearchPayload } | { ok: false; error: string }

/** 校验结论：要么给一份补齐缺省值的条件，要么给一句人话错误 */
export type LineSearchValidation = { ok: true; value: NormalizedLineSearchRequest } | { ok: false; error: string }

/** 季判断（白名单，只认 mygo / avemujica） */
export function isLineSeries(value: unknown): value is LineSeries {
  return typeof value === 'string' && (LINES_SERIES as readonly string[]).includes(value)
}

/** 是不是 [min, max] 里的安全整数（字符串 '3'、2.5、NaN 一律不算） */
function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}

function reject(error: string): LineSearchValidation {
  return { ok: false, error }
}

/**
 * 校验并补齐检索条件。**主进程对每一条 lines:search 都会先调它**，单元自检也直接调它。
 *
 * 规则（错了就给一句人话，不抛异常、不猜着修）：
 *   · 必须是一份结构化对象（不是文字、不是列表）；
 *   · query 必须是文字，去掉两端空白后非空、且不超过 200 字；
 *   · series 只认白名单 mygo / avemujica（空串 / null / 不传 = 不限）；
 *   · episodeNo / characterId 必须是正整数（不传 = 不限）；
 *   · limit 是 1~200 的整数（不传 = 20）；offset 是 ≥ 0 的整数（不传 = 0）。
 */
export function validateLineSearchRequest(input: unknown): LineSearchValidation {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return reject('检索条件格式不对：应该是一份结构化条件（关键词 + 筛选 + 翻页），不是一段文字、也不是一个列表。')
  }
  const source = input as Record<string, unknown>

  if (typeof source.query !== 'string') {
    return reject('检索条件里缺少关键词：query 必须是一段文字。')
  }
  const query = source.query.trim()
  if (query === '') {
    return reject('还没输入要搜的词 —— 先在搜索框里打几个字，再按回车或点「搜索」。')
  }
  if (query.length > LINE_QUERY_MAX_LENGTH) {
    return reject(
      `关键词太长了：最多 ${LINE_QUERY_MAX_LENGTH} 个字，现在有 ${query.length} 个。少打一点再搜。`
    )
  }

  let series: LineSeries | null = null
  if (source.series !== undefined && source.series !== null && source.series !== '') {
    if (!isLineSeries(source.series)) {
      return reject(
        `不认识的季：${String(source.series)}。只能选「全部」、S1（mygo）或 S2（avemujica）。`
      )
    }
    series = source.series
  }

  let episodeNo: number | null = null
  if (source.episodeNo !== undefined && source.episodeNo !== null) {
    if (!isIntegerInRange(source.episodeNo, 1, Number.MAX_SAFE_INTEGER)) {
      return reject(`集数必须是 1、2、3 这样的正整数（现在收到的不是）。不想筛就留空。`)
    }
    episodeNo = source.episodeNo
  }

  let characterId: number | null = null
  if (source.characterId !== undefined && source.characterId !== null) {
    if (!isIntegerInRange(source.characterId, 1, Number.MAX_SAFE_INTEGER)) {
      return reject(`角色编号必须是正整数（现在收到的不是）。可以先用「全部角色」再试。`)
    }
    characterId = source.characterId
  }

  let limit = LINE_SEARCH_DEFAULT_LIMIT
  if (source.limit !== undefined && source.limit !== null) {
    if (!isIntegerInRange(source.limit, 1, LINE_SEARCH_MAX_LIMIT)) {
      return reject(
        `每页条数只能填 1 到 ${LINE_SEARCH_MAX_LIMIT} 之间的整数（现在收到的不是）。`
      )
    }
    limit = source.limit
  }

  let offset = 0
  if (source.offset !== undefined && source.offset !== null) {
    if (!isIntegerInRange(source.offset, 0, Number.MAX_SAFE_INTEGER)) {
      return reject('翻页位置不能是负数，也不能是小数。')
    }
    offset = source.offset
  }

  // 只把上面明确取过的几个字段交出去；input 里夹带的其它东西（比如 runSql）到不了数据层
  return { ok: true, value: { query, series, episodeNo, characterId, limit, offset } }
}

/**
 * 毫秒 → 界面用的时间轴 mm:ss.s（例如 754500 → 12:34.5，按十分之一秒四舍五入）。
 * 拿不到 / 是负数时返回 '--:--'（不编一个假时间）。
 */
export function formatTimeline(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '--:--'
  const tenths = Math.round(ms / 100)
  const minutes = Math.floor(tenths / 600)
  const seconds = Math.floor((tenths % 600) / 10)
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths % 10}`
}

/** 季名显示：认得的给「S1 · MyGO!!!!!」这种写法，认不得就如实说认不得 */
export function describeSeries(series: string | null): string {
  if (series === null || series === '') return '季未知'
  const label = (LINE_SERIES_LABELS as Record<string, string | undefined>)[series]
  return label ?? `未知季（${series}）`
}
