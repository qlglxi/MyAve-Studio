/**
 * 数据层 · 字幕入库（P3-T01 step 4）
 *
 * 一句话：把 `main/subtitles/parse.ts` 清洗出来的台词写进 `lines` 表，
 * 并保证**同一份字幕重复导入不会翻倍**。
 *
 * 幂等靠 `ext_id`：格式 `sub:<季>:<集两位>:<序号四位>`，例如 `sub:mygo:03:0007`。
 * 每次导入前先把这一集里同样前缀的旧行删掉，再整批插入 ——
 * 这样字幕文件改了（多了几句、少了几句）也不会留下上一版的多余行；
 * "删了多少"就是界面上的「更新」，"插了多少"就是「新增」。
 *
 * 红线（照 P1-T02 / P3-T01 的规矩）：
 *   · 认不出的季 / 集**不写库**（上层已经拦了，这里再拦一次）；
 *   · 一集解析出 0 条**不写库**，也不删旧数据（否则一次误操作就把已有台词清空）；
 *   · 整个导入在一个事务里，中途出错整体回滚，不留半批；
 *   · 本文件不 import electron（库句柄是传进来的），所以能在普通 node 里跑逻辑自检。
 */
import type { Database } from 'better-sqlite3'
import type { LineSeries } from '../../shared/lines'
import type { SubtitleCue } from '../subtitles/parse'

/** 一份要入库的字幕（已经过解析与季/集推断） */
export interface SubtitleImportFile {
  /** 原始文件名（只用来写 source 字段与报错，不进 ext_id） */
  fileName: string
  series: LineSeries
  episodeNo: number
  cues: SubtitleCue[]
}

export interface SubtitleImportOutcome {
  inserted: number
  updated: number
  /** 解析出 0 条、因此整份跳过的文件数 */
  skippedFiles: number
  byEpisode: Array<{ series: LineSeries; episodeNo: number; count: number }>
  warnings: string[]
}

/** ext_id 前缀：同一集的所有字幕行都带它，方便整批替换 */
export function subtitleExtIdPrefix(series: LineSeries, episodeNo: number): string {
  return `sub:${series}:${String(episodeNo).padStart(2, '0')}:`
}

/** 一集里要写入的每一行 ext_id（序号从 1 起，四位补零便于排序） */
export function subtitleExtId(series: LineSeries, episodeNo: number, index: number): string {
  return `${subtitleExtIdPrefix(series, episodeNo)}${String(index + 1).padStart(4, '0')}`
}

/** 查 episodes 表拿到 (季, 集) → id */
function loadEpisodeIds(db: Database): Map<string, number> {
  const map = new Map<string, number>()
  const rows = db.prepare('SELECT id, series, episode_no FROM episodes').all() as Array<{
    id: number
    series: string
    episode_no: number
  }>
  for (const row of rows) map.set(`${row.series}:${row.episode_no}`, row.id)
  return map
}

/**
 * 入库。返回新增 / 更新 / 跳过与按集汇总。
 * 抛异常 = 整批都没写（事务已回滚）。
 */
export function importSubtitleCues(db: Database, files: SubtitleImportFile[]): SubtitleImportOutcome {
  const episodeIds = loadEpisodeIds(db)
  const outcome: SubtitleImportOutcome = {
    inserted: 0,
    updated: 0,
    skippedFiles: 0,
    byEpisode: [],
    warnings: []
  }

  // 先按 (季, 集) 分组：同一个文件里两集混在一起也能各自算清
  const groups = new Map<string, { series: LineSeries; episodeNo: number; cues: SubtitleCue[]; names: Set<string> }>()
  for (const file of files) {
    if (file.cues.length === 0) {
      outcome.skippedFiles += 1
      outcome.warnings.push(`「${file.fileName}」解析完 0 条，整份跳过（库里原有的这一集数据保持不动）`)
      continue
    }
    const key = `${file.series}:${file.episodeNo}`
    const group = groups.get(key)
    if (group) {
      group.cues.push(...file.cues)
      group.names.add(file.fileName)
    } else {
      groups.set(key, {
        series: file.series,
        episodeNo: file.episodeNo,
        cues: [...file.cues],
        names: new Set([file.fileName])
      })
    }
  }

  const deleteStmt = db.prepare('DELETE FROM lines WHERE ext_id LIKE ?')
  const countStmt = db.prepare('SELECT COUNT(*) AS n FROM lines WHERE ext_id LIKE ?')
  const insertStmt = db.prepare(`
    INSERT INTO lines (ext_id, episode_id, character_id, start_ms, end_ms, mid_ms, duration_ms,
                       text, alt, speaker, style, kind, shot, importance, analysis, source)
    VALUES (?, ?, NULL, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, 1, NULL, ?)
  `)

  const run = db.transaction(() => {
    for (const group of groups.values()) {
      const episodeId = episodeIds.get(`${group.series}:${group.episodeNo}`)
      if (!episodeId) {
        // 剧集表里没有这一集：不猜、不建，如实报出来（多半是集数推断错了）
        outcome.warnings.push(
          `库里没有「${group.series} 第 ${group.episodeNo} 集」，这一批没有导入（请核对文件名的集数）`
        )
        continue
      }
      const prefix = subtitleExtIdPrefix(group.series, group.episodeNo)
      // LIKE 必须带 % 才是「这一集全部字幕行」；只给前缀等于「精确等于前缀」，一条都删不掉
      const pattern = prefix + '%'
      const replaced = Number((countStmt.get(pattern) as { n: number }).n)
      deleteStmt.run(pattern)


      // 合并后的台词要按时间轴排序再写：读库时按 (季, 集, 时间轴) 排才顺
      const sorted = [...group.cues].sort((a, b) =>
        a.startMs === b.startMs ? a.endMs - b.endMs : a.startMs - b.startMs
      )
      sorted.forEach((cue, index) => {
        insertStmt.run(
          subtitleExtId(group.series, group.episodeNo, index),
          episodeId,
          cue.startMs,
          cue.endMs,
          Math.floor((cue.startMs + cue.endMs) / 2),
          Math.max(0, cue.endMs - cue.startMs),
          cue.text,
          cue.style === '' ? null : cue.style,
          cue.kind === 'sign' ? 'sign' : 'dialog',
          `subtitle:${[...group.names].join(',')}`.slice(0, 200)
        )
      })

      outcome.inserted += sorted.length
      outcome.updated += replaced
      outcome.byEpisode.push({ series: group.series, episodeNo: group.episodeNo, count: sorted.length })
    }
    // 汇总按季 / 集排序，界面照这个顺序显示
    outcome.byEpisode.sort((a, b) =>
      a.series === b.series ? a.episodeNo - b.episodeNo : a.series.localeCompare(b.series)
    )
  })

  run()
  return outcome
}

/** 现有一集里有多少条字幕行（自检用：验证重复导入不翻倍） */
export function countSubtitleLines(db: Database, series: LineSeries, episodeNo: number): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM lines WHERE ext_id LIKE ?')
    .get(subtitleExtIdPrefix(series, episodeNo) + '%') as { n: number } | undefined
  return row?.n ?? 0
}
