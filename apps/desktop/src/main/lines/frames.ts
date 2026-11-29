/**
 * 画面窗口装配（P3-T03）· 纯函数
 *
 * 输入是数据层给的邻居（主帧 + 前 N 条 + 后 N 条，都是库里的行），
 * 输出是界面直接能画的一串帧：谁在中间、每张图拿不拿得到、为什么拿不到。
 *
 * 为什么单独一层：
 *   边界情况全在这里（这一集第一句 / 最后一句 / 这条没抽帧 / 一条相邻的都没有），
 *   放 IPC 里就没法用普通 node 自检；放界面里又会被样式淹没。这里纯函数，跑得快、测得全。
 *
 * 三件必须诚实的事（对应任务书 forbidden）：
 *   · 越界不是错误：开头/结尾就少几张，给出提示，**不编造**、不崩溃；
 *   · 拿不到图要说清原因（没配目录 / 没抽帧 / 路径不合法 / 文件不见了），不画破图；
 *   · 同一批结果在缓存有效期内复用，**不重复解析**（缓存本体在 frames-cache.ts）。
 */
import { SHOT_NEIGHBOR_RADIUS, describeShotMissing } from '../../shared/lines-shot'
import type { LineShotFrame, ShotCandidate, ShotMissingReason } from '../../shared/lines-shot'

export interface AssembleInput {
  /** 主帧对应的那条台词；库里没找到就是 null */
  main: ShotCandidate | null
  /** 主帧之前的若干条（**时间轴升序**，越靠后越接近主帧） */
  prev: ShotCandidate[]
  /** 主帧之后的若干条（时间轴升序，越靠前越接近主帧） */
  next: ShotCandidate[]
  /** 把 shot 字段变成地址；拿不到时给原因 */
  resolve: (shot: string | null) => { url: string } | { url: null; reason: ShotMissingReason }
  /** 主帧左右各带几张（默认 SHOT_NEIGHBOR_RADIUS） */
  radius?: number
}

export interface AssembleResult {
  frames: LineShotFrame[]
  hasMain: boolean
  notice: string | null
}

/** 把一条候选 + 偏移装配成一帧（地址解析失败也要保留这一帧，标明原因） */
function toFrame(candidate: ShotCandidate, offset: number, resolve: AssembleInput['resolve']): LineShotFrame {
  const resolved = resolve(candidate.shot)
  return {
    lineId: candidate.id,
    offset,
    startMs: candidate.startMs,
    text: candidate.text,
    url: resolved.url,
    missing: resolved.url === null ? resolved.reason : null
  }
}

/**
 * 装配窗口。规则：
 *   · 主帧永远在中间（offset 0），前面取最近的 radius 条、后面取最近的 radius 条；
 *   · 邻居不够（这一集开头 / 结尾）就少几张 —— 这是正常状态，notice 里说明，不当错误；
 *   · 主帧在库里找不到 → frames 为空、hasMain=false，notice 说明"可能被删了"；
 *   · 有帧拿不到图 → notice 写清缺几张、可能是什么原因（不逐帧刷屏）。
 */
export function assembleFrames(input: AssembleInput): AssembleResult {
  const radius = Math.max(0, Math.trunc(input.radius ?? SHOT_NEIGHBOR_RADIUS))

  if (!input.main) {
    return { frames: [], hasMain: false, notice: '这条台词在库里找不到了（可能被删掉了）。换一条试试。' }
  }

  const before = input.prev.slice(Math.max(0, input.prev.length - radius))
  const after = input.next.slice(0, radius)

  const frames: LineShotFrame[] = []
  before.forEach((candidate, index) => {
    frames.push(toFrame(candidate, index - before.length, input.resolve))
  })
  frames.push(toFrame(input.main as ShotCandidate, 0, input.resolve))
  after.forEach((candidate, index) => {
    frames.push(toFrame(candidate, index + 1, input.resolve))
  })

  const mainFrame = frames.find((frame) => frame.offset === 0) as LineShotFrame
  const hasMain = mainFrame.url !== null

  const notices: string[] = []
  if (!hasMain) {
    notices.push(describeShotMissing(mainFrame.missing, true))
  }
  const missingNeighbors = frames.filter((frame) => frame.offset !== 0 && frame.url === null).length
  if (missingNeighbors > 0) {
    notices.push(`前后有 ${missingNeighbors} 张画面拿不到，已跳过。`)
  }
  if (before.length === 0 && after.length === 0) {
    notices.push('这一集里只有这一句对上了，前后没有相邻台词，所以只有一张画面。')
  } else if (before.length === 0) {
    notices.push('这是这一集的第一句，前面没有画面了。')
  } else if (after.length === 0) {
    notices.push('这是这一集的最后一句，后面没有画面了。')
  }

  return { frames, hasMain, notice: notices.length > 0 ? notices.join(' ') : null }
}

// 文案统一在 shared/lines-shot.ts 的 describeShotMissing（渲染层要用同一份，别各写一套）