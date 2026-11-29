/**
 * 台词导出的排版与序列化（P3-T07）
 *
 * 纯逻辑：把一批「要导出的台词」变成 txt / csv 两种文本。不碰文件、不碰库，所以能直接单元自检。
 *
 * 三条硬要求（都来自任务书的 forbidden / acceptance）：
 *   1. **导出内容跟着当前筛选走**，不是导全库 —— 由调用方把"当前筛选条件"一起传进来，
 *      这里只负责把条件写进文件抬头，好让拿到文件的人知道这是"搜了什么之后导出的"；
 *   2. **中文不许乱码**：两种格式都带 UTF-8 BOM（Excel 打开 csv 时靠它认编码）；
 *   3. 字段齐全：季 / 集 / 集标题 / 时间轴 / 角色 / 说话人 / 类型 / 台词正文。
 *
 * csv 的规矩：逗号分隔、字段含逗号/引号/换行就用双引号包起来、内部双引号翻倍（RFC 4180）；
 * 换行用 CRLF —— Excel 对只有 LF 的文件更挑剔。
 */
import type { LineSeries } from './lines'
import { describeSeries, formatTimeline } from './lines'

/** 一行要导出的台词（从检索结果映射过来，只留导出用得上的字段） */
export interface ExportRow {
  series: LineSeries
  episodeNo: number | null
  episodeTitle: string | null
  startMs: number | null
  endMs: number | null
  /** 角色名（characters.name）；没标注就是 null */
  character: string | null
  /** 字幕里的说话人（多半是空的，留给标注） */
  speaker: string | null
  kind: string | null
  text: string
}

/** 导出格式（第 7 周加了 xlsx：导出的「报表」给评审看，txt/csv 给程序吃） */
export type ExportFormat = 'txt' | 'csv' | 'xlsx'

/** 导出时写进抬头的元信息（让文件自己说明来路） */
export interface ExportMeta {
  /** 关键词；空串 = 没填关键词 */
  query: string
  series: LineSeries | null
  episodeNo: number | null
  characterName: string | null
  /** 导出时间（本地时间的可读串，由调用方给，测试可固定） */
  exportedAt: string
  /** 实际导出条数 */
  count: number
  /** 是否因为上限被截断（界面必须如实说） */
  truncated: boolean
  /** 上限是多少条 */
  limit: number
}

/** UTF-8 BOM：没有它，Excel 打开 csv 会把中文读成乱码 */
export const UTF8_BOM = '\uFEFF'

/** csv 单元格：含逗号/引号/换行时用双引号包起来，内部引号翻倍 */
export function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

/** csv 的列顺序（与说明书写的一致） */
export const CSV_COLUMNS = ['季', '集', '集标题', '开始', '结束', '角色', '说话人', '类型', '台词'] as const

/** 一行 → 9 个字段（顺序与 CSV_COLUMNS 对齐） */
function rowFields(row: ExportRow): string[] {
  return [
    describeSeries(row.series),
    row.episodeNo === null ? '' : String(row.episodeNo),
    row.episodeTitle ?? '',
    formatTimeline(row.startMs),
    formatTimeline(row.endMs),
    row.character ?? '',
    row.speaker ?? '',
    row.kind ?? '',
    row.text
  ]
}

/** 生成 csv（含 BOM、CRLF 换行） */
export function buildCsv(rows: ExportRow[]): string {
  const lines = [CSV_COLUMNS.map(csvCell).join(',')]
  for (const row of rows) lines.push(rowFields(row).map(csvCell).join(','))
  return UTF8_BOM + lines.join('\r\n') + '\r\n'
}

/** 抬头里那一行"导出条件"：把筛选写成人话，别让拿到文件的人猜 */
export function describeMeta(meta: ExportMeta): string {
  const parts: string[] = []
  parts.push(meta.query === '' ? '关键词：（空，按筛选列出）' : `关键词：${meta.query}`)
  parts.push(`季：${meta.series === null ? '全部' : describeSeries(meta.series)}`)
  parts.push(`集：${meta.episodeNo === null ? '全部' : `第 ${meta.episodeNo} 集`}`)
  parts.push(`角色：${meta.characterName ?? '全部'}`)
  return parts.join('　|　')
}

/** 生成 txt：抬头 + 分隔线 + 每行一条台词 */
export function buildTxt(rows: ExportRow[], meta: ExportMeta): string {
  const head = [
    'MyAve Studio · 台词导出',
    describeMeta(meta),
    `导出条数：${meta.count}${meta.truncated ? `（已达上限 ${meta.limit} 条，后面的没有导出）` : ''}`,
    `导出时间：${meta.exportedAt}`,
    '─'.repeat(40)
  ]
  const body = rows.map((row) => {
    const where = `${describeSeries(row.series)} 第 ${row.episodeNo ?? '?'} 集`
    const when = formatTimeline(row.startMs)
    const who = row.character ?? row.speaker ?? '（未标注）'
    return `${where} | ${when} | ${who} | ${row.text.replace(/\r?\n/g, ' / ')}`
  })
  return UTF8_BOM + [...head, ...body].join('\r\n') + '\r\n'
}

/** 按格式生成完整文件内容（xlsx 是二进制，走主进程的 `main/lines/xlsx.ts`，不在这里） */
export function serializeExport(rows: ExportRow[], meta: ExportMeta, format: ExportFormat): string {
  return format === 'csv' ? buildCsv(rows) : buildTxt(rows, meta)
}

/**
 * 报表的二维表（第 7 周 · 导出报表）：第一行表头，之后每行一条台词。
 * 只拼数据、不拼 XML —— 渲染层与主进程都能用，xlsx 的字节由主进程那边生成。
 */
export function reportTable(rows: ExportRow[]): string[][] {
  return [[...CSV_COLUMNS], ...rows.map(rowFields)]
}

/** 默认文件名：带上传序号与本机时间，避免覆盖上一份 */
export function exportFileName(meta: ExportMeta, format: ExportFormat, stamp: string): string {
  const safeQuery = meta.query.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 20)
  const queryPart = safeQuery === '' ? '全部' : safeQuery
  return `台词导出_${queryPart}_${stamp}.${format}`
}

// ---------------------------------------------------------------------------
// 跨进程契约（P3-T07：导出）
// ---------------------------------------------------------------------------

/**
 * 导出请求：格式 + **当前筛选条件**。
 * 路径不在这里 —— 主进程弹出保存对话框自己决定，渲染层说不出「写到哪个目录」。
 */
export interface LineExportRequest {
  format: ExportFormat
  request: {
    query: string
    series?: LineSeries | null
    episodeNo?: number | null
    characterId?: number | null
  }
}

export type LineExportResult =
  | { ok: true; filePath: string; count: number; truncated: boolean; format: ExportFormat }
  | { ok: false; error: string }