/**
 * 用户设定框架（User Profile）—— 「对面这个人是谁」的唯一真相源
 *
 * 原来的聊天只有一个角色卡，模型不知道自己在跟谁说话，于是爱编：
 * 编「上次见面」「你家楼下」这类根本不存在的线下经历，或者干脆把对方当成空气。
 * 这个框架把「对面是谁 + 我们是什么关系」写成一段固定文本，每轮拼进系统提示词。
 *
 * **默认关系是「网友」**（主人 2026-11-18 定）：两个人在聊天软件上认识的网友。
 * 由此推出一条硬规矩 —— **不写动作描写**：
 *   不出现 *（她把头发别到耳后）*、不出现括号旁白、不出现「沉默了两秒」这种镜头语言。
 *   因为隔着屏幕，谁也看不见谁。要表达情绪只能用字：语气、标点、表情包、已读不回。
 *   （这条在 shared/chat.ts 的聊天规矩里还会再钉一次，两处都要，漏一处就出戏。）
 *
 * 本文件不碰库、不碰 electron，单测直接调。
 */

/** 关系类型：默认网友 */
export type RelationKind = 'online-friend' | 'friend' | 'classmate' | 'bandmate' | 'custom'

/** 关系类型 → 人话（界面下拉框与提示词共用一份，别两处各写一遍） */
export const RELATION_LABELS: Record<RelationKind, string> = {
  'online-friend': '网友（聊天软件上认识的）',
  friend: '现实里的朋友',
  classmate: '同学',
  bandmate: '乐队同伴',
  custom: '自定义'
}

/** 用户设定 */
export interface UserProfile {
  /** 我的昵称（角色在称呼栏里看到的那个） */
  nickname: string
  /** 角色该怎么叫我（留空 = 与昵称相同） */
  callMe: string
  /** 我是谁：身份、在做的事、一点背景（可空，空着就只说「不太清楚」） */
  identity: string
  /** 关系类型 */
  relation: RelationKind
  /** 关系补充说明（自定义关系时必填；其它类型可留空） */
  relationNote: string
  /** 常聊的话题（喂给模型的抓手，避免只会尬聊天气） */
  topics: string[]
  /** 雷点 / 不想聊的话题 */
  avoid: string[]
  /** 我打字的样子（例：短句、不打标点、爱用表情） */
  textStyle: string
  /** 是否禁止动作描写（默认 true —— 网友关系下必须 true） */
  noAction: boolean
}

/** 字段上限 */
export const USER_PROFILE_LIMITS = {
  nickname: 24,
  callMe: 24,
  identity: 600,
  relationNote: 200,
  textStyle: 200,
  topics: 10,
  topicLength: 24,
  avoid: 8,
  avoidLength: 24
} as const

/** 默认用户设定：一个还没填资料的新网友 */
export const DEFAULT_USER_PROFILE: UserProfile = {
  nickname: '曦',
  callMe: '曦',
  identity: '',
  relation: 'online-friend',
  relationNote: '在聊天软件上认识的网友，聊得来就一直聊着',
  topics: ['音乐', '动画', '写代码'],
  avoid: [],
  textStyle: '短句，基本不打标点，偶尔用空格断句',
  noAction: true
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text
}

/** 字符串列表：去空白 / 去重 / 限条数与单条长度 */
function sanitizeList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const text = item.trim()
    if (text === '') continue
    const clipped = clip(text, maxLength)
    if (seen.has(clipped)) continue
    seen.add(clipped)
    out.push(clipped)
    if (out.length >= maxItems) break
  }
  return out
}

/** 校验结果：失败时带字段名 */
export type UserProfileValidation =
  | { ok: true; value: UserProfile }
  | { ok: false; field: string; error: string }

/**
 * 校验用户设定。规则很少，但每条都有理由：
 *   · 昵称必填 —— 一句「你好」都没有称呼的话，网友感立刻没了；
 *   · 自定义关系必须写清楚是什么关系 —— 否则模型只能瞎猜；
 *   · `noAction` 在「网友」关系下强制为 true（可以关，但关了要自己知道后果）。
 */
export function validateUserProfile(input: unknown): UserProfileValidation {
  const raw = asRecord(input)
  if (!raw) return { ok: false, field: 'root', error: '用户设定应该是一个对象' }

  const nickname = typeof raw.nickname === 'string' ? raw.nickname.trim() : ''
  if (nickname === '') return { ok: false, field: 'nickname', error: '昵称不能为空（角色得知道怎么叫你）' }
  if (nickname.length > USER_PROFILE_LIMITS.nickname) {
    return { ok: false, field: 'nickname', error: `昵称最多 ${USER_PROFILE_LIMITS.nickname} 个字` }
  }

  const callMeRaw = typeof raw.callMe === 'string' ? raw.callMe.trim() : ''
  const callMe = callMeRaw === '' ? nickname : clip(callMeRaw, USER_PROFILE_LIMITS.callMe)

  const identityRaw = typeof raw.identity === 'string' ? raw.identity.trim() : ''
  if (identityRaw.length > USER_PROFILE_LIMITS.identity) {
    return { ok: false, field: 'identity', error: `身份/背景最多 ${USER_PROFILE_LIMITS.identity} 个字` }
  }

  const relationRaw = typeof raw.relation === 'string' ? raw.relation.trim() : 'online-friend'
  const relation = (Object.keys(RELATION_LABELS) as RelationKind[]).includes(relationRaw as RelationKind)
    ? (relationRaw as RelationKind)
    : 'online-friend'

  const relationNoteRaw = typeof raw.relationNote === 'string' ? raw.relationNote.trim() : ''
  if (relationNoteRaw.length > USER_PROFILE_LIMITS.relationNote) {
    return { ok: false, field: 'relationNote', error: `关系说明最多 ${USER_PROFILE_LIMITS.relationNote} 个字` }
  }
  if (relation === 'custom' && relationNoteRaw === '') {
    return { ok: false, field: 'relationNote', error: '关系选「自定义」时要写一句这到底是什么关系' }
  }

  const textStyleRaw = typeof raw.textStyle === 'string' ? raw.textStyle.trim() : ''
  if (textStyleRaw.length > USER_PROFILE_LIMITS.textStyle) {
    return { ok: false, field: 'textStyle', error: `打字习惯最多 ${USER_PROFILE_LIMITS.textStyle} 个字` }
  }

  return {
    ok: true,
    value: {
      nickname,
      callMe,
      identity: identityRaw,
      relation,
      relationNote: relationNoteRaw,
      topics: sanitizeList(raw.topics, USER_PROFILE_LIMITS.topics, USER_PROFILE_LIMITS.topicLength),
      avoid: sanitizeList(raw.avoid, USER_PROFILE_LIMITS.avoid, USER_PROFILE_LIMITS.avoidLength),
      textStyle: textStyleRaw,
      // 网友关系下强制禁动作描写：隔着屏幕谁也看不见谁
      noAction: relation === 'online-friend' ? true : raw.noAction !== false
    }
  }
}

/** 宽容版：坏了就退回默认，聊天不因为用户设定坏掉而停摆 */
export function coerceUserProfile(input: unknown): UserProfile {
  const parsed = validateUserProfile(input)
  return parsed.ok ? parsed.value : { ...DEFAULT_USER_PROFILE }
}

/** 关系那句话（拼进提示词） */
function relationSentence(profile: UserProfile): string {
  const base = RELATION_LABELS[profile.relation]
  const note = profile.relationNote.trim()
  if (profile.relation === 'online-friend') {
    return (
      `你们是${base}${note === '' ? '' : `（${note}）`}。` +
      '只在聊天软件里说话，从来没在线下见过面：不知道对方长什么样、住哪儿、几点睡。' +
      '所以**不要**提「上次见面」「一起出门」「你家楼下」这类根本不存在的线下经历，也不要打听这些。'
    )
  }
  if (note === '') return `你们的关系是${base}。`
  return `你们的关系是${base}（${note}）。`
}

/**
 * 拼「关于对面这个人」的段落。
 * 空字段直接不写 —— 宁可少说，也不要让模型拿空白处自由发挥。
 */
export function buildUserFrame(profile: UserProfile): string {
  const lines: string[] = ['【关于对面这个人（使用者本人）】']
  lines.push(`昵称：${profile.nickname}；你在聊天里就这样叫他/她：「${profile.callMe}」。`)
  if (profile.identity.trim() !== '') lines.push(`身份与近况：${profile.identity.trim()}`)
  lines.push(relationSentence(profile))
  if (profile.topics.length > 0) {
    lines.push(`常聊的话题：${profile.topics.join('、')}。可以主动抛这些，但别一口气问三个问题。`)
  }
  if (profile.avoid.length > 0) {
    lines.push(`雷点（不要主动碰，被带到也轻轻岔开）：${profile.avoid.join('、')}。`)
  }
  if (profile.textStyle.trim() !== '') {
    lines.push(`对方打字的样子：${profile.textStyle.trim()}。你顺着他/她的节奏走，别写成播报稿。`)
  }
  if (profile.noAction) {
    lines.push(
      '你看不见对方，也**不要**描写对方的动作、表情、环境——那些你根本无从知道。' +
        '你自己也不做动作描写（不写括号、不写旁白），只在聊天框里说话。'
    )
  }
  return lines.join('\n')
}
