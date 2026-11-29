/**
 * 从文件名推断「这一份字幕属于哪一季、哪一集」（P3-T01）
 *
 * 为什么必须推断而不是让用户选：主人是拿一整个字幕包（或一个目录）来导的，
 * 一个个手选季/集不现实；而推断错又很致命（台词会挂到别的集上）。
 * 所以规则是**宁可报错也不猜**：认不出就返回 null + 原因，界面把那一条标红不让导。
 *
 * 命名习惯来自实际见过的那几类（都写进单元自检里）：
 *   S01E03 / S1E3 / s02e13             ← 最常见的双季命名
 *   第03话 / 第3集 / 第03話             ← 中文字幕组
 *   [03] / 03 / EP03 / - 03 -           ← 裸编号
 *   BanG Dream! It's MyGO!!!!! - 03     ← 番名 + 编号
 *
 * 季靠关键字认：文件名或所在目录里出现 mygo / 迷子 → mygo；出现 mujica → avemujica。
 * 两个都没有 → 报「认不出是哪一季」（字幕包里同时有两季时，靠目录名区分）。
 */
import type { LineSeries } from '../../shared/lines'

export interface EpisodeGuess {
  series: LineSeries | null
  episodeNo: number | null
  /** 推断依据，给界面显示（"从 S01E03 推断"这种），便于主人核对 */
  basis: string[]
  /** 认不出来时的原因（认出来了就是空数组） */
  problems: string[]
}

const MYGO_PATTERNS = [/mygo/i, /迷子/, /春日影/]
const MUJICA_PATTERNS = [/mujica/i, /アヴェムジカ/]

/** 集数上限：两季都是 13 集，留一点余量；超出这么多八成是把年份当集数了 */
export const MAX_PLAUSIBLE_EPISODE = 60

/** 从路径里取「文件名 + 最近两层目录」当识别依据（字幕包常把季放目录名） */
export function describeSource(filePath: string): string {
  const parts = filePath.replace(/\\/g, '/').split('/').filter((part) => part !== '')
  return parts.slice(-3).join(' / ')
}

/** 季：先看文件名，再看目录名（目录名更可靠的情况：S01/S02 分目录放） */
export function guessSeries(filePath: string): { series: LineSeries | null; basis: string[]; problems: string[] } {
  const normalized = filePath.replace(/\\/g, '/')
  const segments = normalized.split('/').filter((part) => part !== '')
  const fileName = segments[segments.length - 1] ?? ''
  const dirs = segments.slice(0, -1).reverse()

  const matchIn = (text: string): LineSeries | null => {
    if (MUJICA_PATTERNS.some((pattern) => pattern.test(text))) return 'avemujica'
    if (MYGO_PATTERNS.some((pattern) => pattern.test(text))) return 'mygo'
    return null
  }

  const fromFile = matchIn(fileName)
  if (fromFile) {
    return { series: fromFile, basis: [`文件名里有「${fromFile === 'mygo' ? 'MyGO' : 'Mujica'}」`], problems: [] }
  }

  for (const dir of dirs.slice(0, 2)) {
    const fromDir = matchIn(dir)
    if (fromDir) {
      return {
        series: fromDir,
        basis: [`所在目录「${dir}」里有「${fromDir === 'mygo' ? 'MyGO' : 'Mujica'}」`],
        problems: []
      }
    }
  }
  return {
    series: null,
    basis: [],
    problems: ['认不出这是 MyGO 那一季还是 Ave Mujica 那一季：文件名与所在目录里都没有 mygo / mujica 字样']
  }
}

/** 集数：按"最可靠 → 最宽松"的顺序试，命中一个就停 */
export function guessEpisodeNo(filePath: string): { episodeNo: number | null; basis: string[] } {
  const normalized = filePath.replace(/\\/g, '/')
  const name = (normalized.split('/').pop() ?? '').replace(/\.(ass|ssa|srt)$/i, '')
  const stem = name.replace(/[\[\]()【】]/g, ' ')

  const candidates: Array<{ pattern: RegExp; label: string; from: (m: RegExpExecArray) => number }> = [
    { pattern: /\bS(\d{1,2})\s*E(\d{1,3})\b/i, label: 'S..E..', from: (m) => Number(m[2]) },
    { pattern: /第\s*(\d{1,3})\s*[话話集回]/, label: '第 N 话/集', from: (m) => Number(m[1]) },
    { pattern: /\bEP?\s*(\d{1,3})\b/i, label: 'EP N', from: (m) => Number(m[1]) },
    { pattern: /(?:^|[\s._-])\[?(\d{1,3})\]?(?=$|[\s._-])/, label: '裸编号', from: (m) => Number(m[1]) }
  ]

  for (const candidate of candidates) {
    const match = candidate.pattern.exec(stem)
    if (!match) continue
    const value = candidate.from(match)
    if (!Number.isInteger(value) || value <= 0 || value > MAX_PLAUSIBLE_EPISODE) continue
    return { episodeNo: value, basis: [`从「${match[0].trim()}」按 ${candidate.label} 推断`] }
  }
  return { episodeNo: null, basis: [] }
}

/** 合起来：季 + 集 + 依据 + 问题 */
export function guessEpisode(filePath: string): EpisodeGuess {
  const series = guessSeries(filePath)
  const episode = guessEpisodeNo(filePath)
  const problems = [...series.problems]
  if (episode.episodeNo === null) {
    problems.push('认不出这是第几集：文件名里看不出 S01E03 / 第 3 话 / [03] 这类编号')
  }
  return {
    series: series.series,
    episodeNo: episode.episodeNo,
    basis: [...series.basis, ...episode.basis],
    problems
  }
}
