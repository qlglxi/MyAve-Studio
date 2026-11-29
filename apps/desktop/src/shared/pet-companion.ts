/**
 * 桌面陪伴的提醒逻辑与文案（DP-07）
 *
 * 两个提醒：**久坐**（默认为关，用户开了才提醒）与**喝水**。
 * 三条硬要求（任务书）：
 *   1. 默认不打扰：`companionEnabled` 默认 false，关掉之后主进程不再有任何计时噪音；
 *   2. 免打扰时段零提醒（复用桌宠那套 `pet.quiet.*`）；
 *   3. 文案按角色口吻：爱音是活泼催，祥子是嫌弃式关心 —— 但都**明确标成「提醒」**，
 *      不许冒充台词库里的台词（台词气泡那条红线不能被这里绕过去）。
 *
 * 这里只有纯逻辑与文案表：不碰库、不碰 electron、不发通知。
 * 系统级通知不接（任务书明确 out），提醒只通过桌宠气泡出现，不强制弹窗。
 */

/** 提醒种类 */
export type ReminderKind = 'sit' | 'water'

/** 一条提醒 */
export interface ReminderMessage {
  kind: ReminderKind
  /** 按角色口吻写的正文（来自本地文案表，不是台词库） */
  text: string
  /** 这条是"软件提醒"，界面要标出来，避免被当成角色台词 */
  label: '提醒'
  /** 该起来了 / 该喝水了，给界面做图标或颜色用的语义 */
  tone: 'move' | 'drink'
}

/**
 * 提醒文案（爱音活泼催、祥子嫌弃式关心）。
 * 这是**软件提醒**，不是角色台词；写的时候刻意不模仿角色卡里的原句。
 */
export const REMINDER_TEXTS = {
  anon: {
    sit: 'ねえねえ、ちょっと！你已经坐好久啦，起来伸个懒腰嘛～ 我等你回来！',
    water: '喂喂，水杯空了吧？去接杯水嘛，嗓子干了可唱不了歌哦！'
  },
  sakiko: {
    sit: '……你打算一直坐着到什么时候？站起来走两步。别让我说第二遍。',
    water: '水。现在就去。……我可不想哪天听你说嗓子不舒服。'
  }
} as const

/** 每种提醒两次之间最少隔多久（防止连着催） */
export const REMINDER_COOLDOWN_MS = 5 * 60 * 1000

/** 久坐 / 喝水的默认间隔（分钟） */
export const DEFAULT_SIT_MINUTES = 50
export const DEFAULT_WATER_MINUTES = 45

/**
 * 到点了吗。
 * `lastAt` 为 null 表示"这一轮还没提醒过"→ 从 `startedAt` 起算。
 * 时间被往回拨（用户改系统时间）时按"没到点"处理，不追着催。
 */
export function isReminderDue(options: {
  now: number
  lastAt: number | null
  startedAt: number
  intervalMs: number
}): boolean {
  const baseline = options.lastAt ?? options.startedAt
  if (!Number.isFinite(baseline) || options.intervalMs <= 0) return false
  const elapsed = options.now - baseline
  if (elapsed < 0) return false
  return elapsed >= options.intervalMs
}

/** 下一次该提醒的时刻（给自检与日志用） */
export function nextReminderAt(options: { lastAt: number | null; startedAt: number; intervalMs: number }): number {
  const baseline = options.lastAt ?? options.startedAt
  return baseline + Math.max(0, options.intervalMs)
}

/** 按角色取一条提醒文案；角色不认识就退到爱音那套（不报错、不编新句子） */
export function reminderMessage(kind: ReminderKind, character: string): ReminderMessage {
  const voice = character === 'sakiko' ? REMINDER_TEXTS.sakiko : REMINDER_TEXTS.anon
  return {
    kind,
    text: voice[kind],
    label: '提醒',
    tone: kind === 'sit' ? 'move' : 'drink'
  }
}
