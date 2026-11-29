/**
 * 剧情浏览的跨进程契约（P3-T06）
 *
 * 四种视图（按集 / 按角色 / 名场面 / 剧情线）都只要**同一份概览数据**：
 *   · 每集有多少条台词、标题补到哪了；
 *   · 每个角色有多少条台词，以及**未标注**的有多少（红线：未标注绝不能并进任何角色）；
 *   · 被标成名场面的台词（importance 高的那些）。
 * 概览一次取回，切视图不重新查库 —— 数据量很小（26 集 + 10 个角色）。
 *
 * 写操作只有两条，都故意做得很窄：
 *   · 补录集标题（改 episodes.title）；
 *   · 标记 / 取消名场面（改 lines.importance，范围 1~5）。
 *
 * 本文件是纯逻辑（校验 + 类型），主进程、preload、渲染层共用。
 */
import type { LineSeries } from './lines'

/** 集标题长度上限（中文 40 字足够，长的就该放简介里了） */
export const MAX_EPISODE_TITLE = 40

/** 名场面的门槛：importance 到这个数就算「名场面」 */
export const LANDMARK_MIN_IMPORTANCE = 3

/** 一集的概览 */
export interface EpisodeOverview {
  series: LineSeries
  episodeNo: number
  /** 补录的标题；null = 还没补 */
  title: string | null
  /** 这一集有多少条台词 */
  lineCount: number
  /** 最早 / 最晚一条台词的时间轴（毫秒）；没有台词就是 null */
  firstMs: number | null
  lastMs: number | null
}

/** 一个角色的概览 */
export interface CharacterOverview {
  id: number
  slug: string
  name: string
  /** 归属这一季（mygo / avemujica / 其它） */
  band: string | null
  /** 标到这个角色名下的台词条数 */
  lineCount: number
}

/** 一条名场面 */
export interface LandmarkLine {
  id: number
  text: string
  series: LineSeries
  episodeNo: number
  startMs: number | null
  /** 1~5 */
  importance: number
  characterName: string | null
  episodeTitle: string | null
}

/** 浏览页要的全部数据（一次取回） */
export interface LinesOverview {
  episodes: EpisodeOverview[]
  characters: CharacterOverview[]
  /**
   * **未标注**的台词条数（character_id IS NULL）。
   * 这个数字必须单独显示：把它摊进某个角色就是造假（P3-T06 forbidden）。
   */
  unlabeledCount: number
  /** 全部台词条数（给"标注覆盖率"用） */
  totalLines: number
  /**
   * 未标注里「说话人已查明、但不是这十位主角」的分组（按条数降序）。
   *
   * 台词库只有 10 个角色槽位，老师/记者/主持人/女仆/祖父这些一开口就无处可放。
   * 它们记在 lines.speaker 上，**依然不算任何角色**，但要能从「未标注」那个黑箱里分出来。
   */
  extraSpeakers: Array<{ speaker: string; lineCount: number }>
  /** 未标注里**连说话人都还没查明**的条数（character_id 与 speaker 都空） */
  unknownCount: number
  /** 名场面（importance ≥ LANDMARK_MIN_IMPORTANCE，按重要度与时间排序） */
  landmarks: LandmarkLine[]
}

export type LinesOverviewResult = { ok: true; overview: LinesOverview } | { ok: false; error: string }

/** 补录集标题的入参 */
export interface EpisodeTitleInput {
  series: LineSeries
  episodeNo: number
  /** 传空串 = 清掉标题（回到"还没补"） */
  title: string
}

/** 标记名场面的入参 */
export interface ImportanceInput {
  lineId: number
  /** 1~5；1 = 取消名场面 */
  importance: number
}

/** 写操作的结果：成功时回新的概览，界面不用再单独拉一次 */
export type LinesOverviewMutation =
  | { ok: true; overview: LinesOverview }
  | { ok: false; error: string }

/**
 * 集标题校验：去首尾空白、抹掉控制字符、限长；空串 = 清掉标题（返回 null）。
 * 不做「空标题给个默认名」——集标题留空是合法状态（就是还没补）。
 */
export function sanitizeEpisodeTitle(value: unknown): string | null | undefined {
  if (typeof value !== 'string') return undefined
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (cleaned === '') return null
  return cleaned.slice(0, MAX_EPISODE_TITLE)
}

/** importance 夹到 1~5 的整数；非法输入返回 null（由调用方报错，不偷偷兜底成 1） */
export function clampImportance(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return null
  const rounded = Math.round(parsed)
  if (rounded < 1 || rounded > 5) return null
  return rounded
}

/** 季的白名单校验（与 shared/lines 的 LINES_SERIES 同一套值） */
export function isLineSeries(value: unknown): value is LineSeries {
  return value === 'mygo' || value === 'avemujica'
}

/**
 * 标注覆盖率（0~1）。没有台词时算 0，而不是 100% —— 免得"空库"被显示成"全标完了"。
 */
export function labeledRatio(totalLines: number, unlabeledCount: number): number {
  if (!Number.isFinite(totalLines) || totalLines <= 0) return 0
  const labeled = Math.max(0, totalLines - Math.max(0, unlabeledCount))
  return Math.min(1, labeled / totalLines)
}

/** 分页列出某一集 / 某个角色的台词（浏览用；不带关键词） */
export interface LinesPageRequest {
  series?: LineSeries | null
  episodeNo?: number | null
  characterId?: number | null
  limit?: number
  offset?: number
  /** true = 只要未标注的（character_id IS NULL）—— 界面上「未标注」那一组用它 */
  onlyUnlabeled?: boolean
}

/** 浏览用的一条台词（比检索结果少几样：没有命中区间与片段） */
export interface BrowseLine {
  id: number
  text: string
  series: LineSeries
  episodeNo: number
  startMs: number | null
  characterName: string | null
  speaker: string | null
  importance: number
}

export type LinesPageResult =
  | { ok: true; items: BrowseLine[]; total: number; offset: number }
  | { ok: false; error: string }
/**
 * 人工标注（P3-T04 的人工那一半）：把某条台词标给某个角色，或清回「未标注」。
 *
 * `characterId` 传 null = 清掉标注。**不做批量套用**：批量标错比没标更糟，
 * 要批量等 AI 半自动那一半（需要先配好接口）。
 */
export interface CharacterAssignInput {
  lineId: number
  characterId: number | null
}

export type CharacterAssignResult = LinesOverviewMutation

// ---------------------------------------------------------------------------
// 说话人轮转提示与抽查（P3-T04 的另外两半）
// ---------------------------------------------------------------------------

/** 一句已标注的台词（只留找"上一条"要用的三样） */
export interface LabeledLine {
  startMs: number
  characterId: number
  name: string
}

/** 给某条台词的候选（**只是候选**，必须由人确认才写库） */
export interface SpeakerHint {
  lineId: number
  characterId: number
  name: string
  /** 依据：同集里上一条已标注说话的是她 */
  basis: 'previous'
}

/**
 * 在"同一集已标注台词"里找目标时间点之前最近的那一条。
 *
 * 这是**提示**不是判断：只在同一集内看，不跨集、不跨季，也不做任何概率推断。
 * 找不到就返回 null —— 宁可没有提示，也不编一个候选。
 */
export function previousSpeaker(labeled: readonly LabeledLine[], targetStartMs: number): LabeledLine | null {
  let best: LabeledLine | null = null
  for (const item of labeled) {
    if (!Number.isFinite(item.startMs) || item.startMs >= targetStartMs) continue
    if (best === null || item.startMs > best.startMs) best = item
  }
  return best
}

/** 抽查一次最多抽多少条（太多主人也看不完） */
export const SAMPLE_MAX = 50
/** 抽查默认条数 */
export const SAMPLE_DEFAULT = 10

/** 抽查请求：只给条数，别的都不给（抽谁由库随机决定） */
export interface SampleLabeledRequest {
  limit?: number
}

export type SampleLabeledResult =
  | { ok: true; items: BrowseLine[]; requested: number }
  | { ok: false; error: string }

/** 轮转提示请求：一次给一页的 id（逐条 IPC 太吵） */
export interface SpeakerHintsRequest {
  lineIds: number[]
}

export type SpeakerHintsResult =
  | { ok: true; hints: SpeakerHint[] }
  | { ok: false; error: string }