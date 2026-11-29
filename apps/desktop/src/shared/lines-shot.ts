/**
 * 画面预览（P3-T03）的跨进程契约 —— 纯类型与常量。
 *
 * 不 import electron / better-sqlite3 / node:fs：
 * 主进程、preload、渲染层与单元自检引用的是同一份，规则才不会各自漂移。
 *
 * 边界（沿用 P2-T02 定下的白名单思路）：
 *   · 渲染层只收到「帧的语义信息 + 一个由主进程生成的地址」，**拿不到磁盘路径**；
 *   · 地址形状固定为 `myave-shot://frame/<URL 编码过的相对路径>`，由主进程解释；
 *   · 目录白名单在 main/lines/shots.ts：只可能在主人选的那一个帧图目录里命中。
 */

/** 自定义协议 scheme（登记特权必须赶在 app ready 之前） */
export const SHOT_PROTOCOL = 'myave-shot'

/** 地址里的 host：`myave-shot://frame/...`，除了 frame 一律不认 */
export const SHOT_HOST = 'frame'

/** 允许的帧图扩展名（白名单，比较时统一转小写） */
export const SHOT_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'] as const

/** 主帧左右各带几张 —— 任务书写「前后若干帧」，这里钉死 2（主帧 + 前后各 2 = 最多 5 张） */
export const SHOT_NEIGHBOR_RADIUS = 2

/** 帧图目录现在是什么状态（界面据此决定显示图 / 显示引导） */
export interface LineShotState {
  /** 主人显式选过目录并写进了 settings（false = 用的是自动发现的开发期目录，或者一个都没有） */
  configured: boolean
  /** 实际使用的根目录；null = 一个候选都没有 */
  rootDir: string | null
  /** 根目录存在且确实是目录 */
  rootExists: boolean
  /** 根目录里找到了帧图架子（有 shots 子目录，或它自己就是装着集数子目录的 shots 目录） */
  framesReady: boolean
  /** 抽样数到的帧图数量（最多数到上限就停） */
  frameCount: number
  /** true = 上面那个数是封顶值，真实数量比它多 */
  frameCountCapped: boolean
  /** 给主人看的一句大白话（没配好时是引导，配好了是确认） */
  notice: string
}

/** 一帧拿不到图的原因（界面按原因给不同的提示，不笼统写"出错了"） */
export type ShotMissingReason =
  /** 还没配帧图目录 */
  | 'not-configured'
  /** 库里这条台词的 shot 字段是空的（还没抽帧） */
  | 'no-shot-field'
  /** 路径本身不合法（绝对路径 / .. 穿越 / 扩展名不在白名单） */
  | 'bad-path'
  /** 路径合法但盘上没有这个文件 */
  | 'file-missing'

/** 帧窗口里的一帧 */
export interface LineShotFrame {
  /** 这条台词在 lines 表里的 id */
  lineId: number
  /** 相对主帧的偏移：0 = 主帧，-1 = 前一句，+1 = 后一句 */
  offset: number
  /** 这一句的开始时间（毫秒）；没有就 null（界面写"时间未知"） */
  startMs: number | null
  /** 这一句的正文 */
  text: string
  /** 图片地址（只有拿得到时才给；拿不到时为 null 且 missing 必有值） */
  url: string | null
  /** 拿不到图的原因（url 为 null 时必有值） */
  missing: ShotMissingReason | null
}

/** 一次取帧的完整结果 */
export interface LineShotFrames {
  /** 主帧那条台词的 id */
  lineId: number
  /** 主帧所在的集（没有时为 null） */
  episodeNo: number | null
  /** 主帧所在的季（mygo / avemujica；没有时为 null） */
  series: string | null
  /** 按时间轴从早到晚排好的帧（主帧一定在中间；两头缺就少几张） */
  frames: LineShotFrame[]
  /** 主帧有没有拿到图 */
  hasMain: boolean
  /** true = 这次复用了缓存（验收项「不重复抽帧」的证据） */
  cached: boolean
  /** 拼这一次花了多少毫秒 */
  elapsedMs: number
  /** 帧图目录的现状（界面用它的 notice 做引导） */
  state: LineShotState
  /** 需要如实告诉主人的事（越界 / 跳过了几张 / 没配目录）；null = 一切正常 */
  notice: string | null
}

/** 统一返回形状：成功带值，失败带给人看的原因（不抛异常、不假装成功） */
export type LineShotResult<T> = { ok: true; value: T } | { ok: false; error: string }

/** 数据层给出的一帧候选（还没解析成地址） */
export interface ShotCandidate {
  id: number
  startMs: number | null
  midMs: number | null
  shot: string | null
  text: string
}
/**
 * 把"拿不到图"的原因翻成一句人话（主帧与相邻帧的措辞略有不同）。
 * 放共享层是因为主进程装配（frames.ts）与渲染层占位（LinesView）要用同一套文案，
 * 两处各写一份必然漂移 —— 一边说"没抽帧"、一边说"文件不在了"，主人就不知道该信谁。
 */
export function describeShotMissing(reason: ShotMissingReason | null, isMain: boolean): string {
  switch (reason) {
    case 'not-configured':
      return '还没选帧图目录，所以看不了画面。点「选帧图目录」选一次就好。'
    case 'no-shot-field':
      return isMain ? '这条台词还没有抽帧记录（库里的画面字段是空的）。' : '相邻的台词里有的还没抽帧。'
    case 'bad-path':
      return '这条台词的画面路径不合法（可能是随便填的），已拒绝读取。'
    case 'file-missing':
      return isMain ? '这条台词的画面文件不在了（帧图目录选错了，或者文件被删了）。' : '有的画面文件不在了，已跳过。'
    default:
      return '这张画面现在拿不到。'
  }
}