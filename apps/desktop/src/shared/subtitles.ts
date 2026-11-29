/**
 * 字幕导入的跨进程契约（P3-T01）
 *
 * 这里只有**类型与常量**（纯数据，不 import electron / 不作解析），
 * 解析与清洗在 `main/subtitles/parse.ts`，写库在 `main/data/lines-import.ts`。
 *
 * 边界（照 P2-T02 / P3-T02 的规矩）：
 *   · 渲染层**拿不到文件路径**：预读取回的是文件名与统计；确认入库时只递回一个 token，
 *     真正的路径留在主进程内存里（否则渲染层就等于拿到了"读任意文件"的能力）；
 *   · 渲染层也**指定不了**导入目标：季与集由主进程按文件名推断，推断不出来就报错，
 *     绝不"先塞进随便哪一集再说"。
 */

import type { LineSeries } from './lines'

/** 允许导入的字幕扩展名（文本字幕） */
export const SUBTITLE_TEXT_EXTENSIONS = ['.ass', '.ssa', '.srt'] as const

/**
 * 明确**不支持**的字幕格式：图形字幕要 OCR，硬字幕要从视频里认字，
 * 都不是这一条任务的范围（P3-T01 notes 要求"明确报告，不要静默产出空库"）。
 */
export const SUBTITLE_UNSUPPORTED_EXTENSIONS: Record<string, string> = {
  '.sup': '图形字幕（PGS / hdmv_pgs）要做 OCR 才能变成文本，暂时不支持',
  '.sub': '图形字幕（VobSub）要做 OCR 才能变成文本，暂时不支持；如果这是 MicroDVD 文本格式，请改存成 .srt',
  '.idx': '这是 VobSub 的索引文件，真正的图形在 .sub 里，两者都需要 OCR',
  '.mks': 'Matroska 字幕封装暂不支持，请先导出成 .ass 或 .srt',
  '.vtt': 'WebVTT 还没接（格式很接近 SRT，属于后续增强）',
  '.txt': '纯文本没有时间轴，导进来也检索不到"第几分几秒"，请改用 .srt 或 .ass'
}

/** 按样式名判定的三类去向 */
export type SubtitleStyleVerdict = 'dialogue' | 'sign' | 'skip'

/** 一个样式名的统计（界面上的"统计表"就是它） */
export interface SubtitleStyleStat {
  style: string
  count: number
  verdict: SubtitleStyleVerdict
}

/** 各类被跳过的条数（给"为什么只剩这么点"一个交代） */
export interface SubtitleDropped {
  /** 样式名命中 OP / ED / 歌词等 */
  byStyle: number
  /** 画面文字（sign），默认不入库 */
  sign: number
  /** 太短或清洗后为空 */
  empty: number
  /** ASS 的 Comment 行 */
  comment: number
}

/** 一份字幕的预读结果（**只有文件名，没有路径**） */
export interface SubtitleFilePreview {
  /** 文件名（不含目录）——给主人确认是哪一份 */
  name: string
  format: 'ass' | 'srt' | 'unknown'
  /** 实际用的编码：utf-8 / gb18030 / big5 / shift_jis */
  encoding: string
  /** 推断出的季；null = 没认出来（这一份不能导入） */
  series: LineSeries | null
  /** 推断出的集数；null = 没认出来 */
  episodeNo: number | null
  /** 清洗合并后**将要入库**的条数 */
  cueCount: number
  dropped: SubtitleDropped
  /** 按样式名的统计（含被丢掉的），界面直接画表 */
  stats: SubtitleStyleStat[]
  /** 这一份的问题（编码回退、格式不认、集数认不出…）；空 = 没问题 */
  warnings: string[]
  /** 硬错误：这一份**不能**导入的原因；null = 可以导入 */
  error: string | null
}

/** 预读的总结果。token 用于"确认入库"，路径只存在主进程里 */
export interface SubtitlePreview {
  token: string
  files: SubtitleFilePreview[]
  /** 所有能导入的文件合计多少条 */
  totalCues: number
  /** 全局提示（例如"有 2 个文件格式不支持，已跳过"） */
  warnings: string[]
}

/** 入库结果 */
export interface SubtitleImportReport {
  /** 新插入的行数 */
  inserted: number
  /** 覆盖已有行的数量（同一份字幕再导一次就是覆盖，不会翻倍） */
  updated: number
  /** 因为这一份解析出 0 条而被跳过的文件数 */
  skippedFiles: number
  /** 按季 / 集汇总的条数 */
  byEpisode: Array<{ series: LineSeries; episodeNo: number; count: number }>
  warnings: string[]
  elapsedMs: number
}

export type SubtitlePreviewResult = { ok: true; preview: SubtitlePreview } | { ok: false; error: string }
export type SubtitleImportResult = { ok: true; report: SubtitleImportReport } | { ok: false; error: string }
