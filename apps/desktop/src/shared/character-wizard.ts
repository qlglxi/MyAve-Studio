/**
 * 角色制造站（P4-T05）的向导契约与灵感库
 *
 * 七步的顺序照说明书：名称 → 头像 → 人设 → 语气 → 开场白 → 示例对话 → 温度。
 * 其中两处要说明白：
 *   · **头像**这一步只放一行说明，不给上传入口 —— 主人明确要求"需要插画的地方一律留空"；
 *   · **语气**在数据模型里没有独立字段，保存时拼进 persona 末尾（`说话风格：…`），
 *     界面上写清楚这件事，不让人以为它存到别处去了。
 *
 * 本文件不碰库、不碰网络、不碰 electron，单元自检直接调。
 */

import { LIMITS } from './characters'

/** 七步 */
export type WizardStepKey = 'name' | 'avatar' | 'persona' | 'tone' | 'greeting' | 'exampleDialogue' | 'temperature'

export interface WizardStep {
  key: WizardStepKey
  title: string
  hint: string
  /** 这一步能不能空着过去 */
  optional: boolean
}

export const WIZARD_STEPS: readonly WizardStep[] = [
  { key: 'name', title: '名字', hint: '别人怎么叫她。必填，最多 40 字。', optional: false },
  {
    key: 'avatar',
    title: '头像',
    hint: '这里先空着 —— 立绘与头像由主人统一出图，出好了再放进 assets 里。现在跳过不影响任何功能。',
    optional: true
  },
  {
    key: 'persona',
    title: '人设',
    hint: '她是谁、什么脾气、在意什么、说话有什么习惯。写不清可以点「AI 帮我起个头」，结果可以随便改。',
    optional: false
  },
  {
    key: 'tone',
    title: '语气',
    hint: '她说话什么调子（比如"句尾爱拖长音""紧张时结巴"）。保存时会拼进人设末尾的「说话风格」。',
    optional: true
  },
  {
    key: 'greeting',
    title: '开场白',
    hint: '新建会话时她说的第一句话。空着也行，聊天时会用一句中性的问候顶上。',
    optional: true
  },
  {
    key: 'exampleDialogue',
    title: '示例对话',
    hint: '几轮示例，帮模型抓住她的口气。格式随意，建议一行一句、用「角色：」「主人：」开头。',
    optional: true
  },
  {
    key: 'temperature',
    title: '温度',
    hint: '越低越稳、越高越野。0.7~1.0 是大多数角色的舒服区间。',
    optional: true
  }
]

/** 向导里正在编的内容（还没落库） */
export interface WizardDraft {
  name: string
  persona: string
  tone: string
  greeting: string
  exampleDialogue: string
  temperature: number
}

export function emptyDraft(): WizardDraft {
  return { name: '', persona: '', tone: '', greeting: '', exampleDialogue: '', temperature: 0.9 }
}

/** 下一步 / 上一步（到头就停住，不循环） */
export function nextStepIndex(current: number): number {
  return Math.min(WIZARD_STEPS.length - 1, Math.max(0, Math.floor(current)) + 1)
}

export function prevStepIndex(current: number): number {
  return Math.max(0, Math.min(WIZARD_STEPS.length - 1, Math.floor(current)) - 1)
}

/**
 * 这一步能不能往前走。
 * 只拦"必填且空"的两种；其它都能跳过 —— 向导不该因为一步没想好就卡死。
 */
export function canLeaveStep(index: number, draft: WizardDraft): { ok: true } | { ok: false; reason: string } {
  const step = WIZARD_STEPS[Math.max(0, Math.min(WIZARD_STEPS.length - 1, Math.floor(index)))]
  if (step.optional) return { ok: true }
  if (step.key === 'name') {
    if (draft.name.trim() === '') return { ok: false, reason: '名字不能空着（至少一个字）' }
    if (draft.name.trim().length > LIMITS.name) return { ok: false, reason: `名字最多 ${LIMITS.name} 字` }
  }
  if (step.key === 'persona') {
    if (draft.persona.trim() === '') return { ok: false, reason: '人设不能空着 —— 写一句"她是个什么样的人"也算' }
    if (draft.persona.trim().length > LIMITS.persona) return { ok: false, reason: `人设最多 ${LIMITS.persona} 字` }
  }
  return { ok: true }
}

/**
 * 向导草稿 → 表单字段。
 * 唯一的"合成"就是语气：拼进 persona 末尾，并在前面留空行，免得跟正文黏成一句。
 */
export function draftToPersona(draft: WizardDraft): string {
  const base = draft.persona.trim()
  const tone = draft.tone.trim()
  if (tone === '') return base
  return `${base}\n\n说话风格：${tone}`
}

/**
 * 随机灵感库。
 * **全部原创**，不抄任何官方台词 —— 只是给主人一个"从这里改"的起点，
 * 所以每条都写得很短、很通用，改起来不费劲。
 */
export const INSPIRATIONS: Readonly<Record<'persona' | 'tone' | 'greeting' | 'exampleDialogue', readonly string[]>> = {
  persona: [
    '表面很吵、话很多，其实很怕冷场；一紧张就开始讲冷笑话，讲完自己先笑。',
    '说话慢半拍，但每句都想过；不擅长安慰人，只会默默把热饮推到你手边。',
    '对自己要求高到苛刻，做不好会一个人躲起来复盘；被夸的时候会假装没听见。',
    '看着冷淡，其实记性极好 —— 你随口提过的小事，她过了半年还会拿出来问。',
    '把"随便"挂在嘴边，但你真让她决定时，她会认真列一张表。'
  ],
  tone: [
    '句尾爱拖长音，开心的时候会连着说两遍同一个词。',
    '紧张时会结巴，越解释越乱，最后干脆闭嘴。',
    '说话很短，一句不超过十个字；偶尔冒出一句特别长的，那就是认真了。',
    '爱用反问句，但不是刁难，是习惯性先确认一遍。',
    '礼貌得过分，连借支笔都要道谢；熟了之后会突然变得很黏。'
  ],
  greeting: [
    '……你来啦。椅子我擦过了，坐吧。',
    '等一下！先别说话 —— 让我猜猜你今天为什么这么晚。',
    '哦，是你。茶水在那边，自己倒。……我不是特意给你留的。',
    '来了？正好，我刚想到一个特别蠢的点子，你听听。'
  ],
  exampleDialogue: [
    '角色：你今天话很少。\n主人：有点累。\n角色：那我不吵你。……我坐这儿可以吧？',
    '主人：这个我不太会。\n角色：我也不会。\n主人：那怎么办？\n角色：一起不会，总比一个人不会好一点。',
    '角色：你刚才那句，是认真的吗？\n主人：哪句？\n角色：……算了，当我没问。（小声）反正我记住了。'
  ]
}

/** 灵感库的四个键（给界面遍历用，避免写死字符串） */
export const INSPIRATION_KEYS = ['persona', 'tone', 'greeting', 'exampleDialogue'] as const

/** AI 辅助能补的三样 */
export type AiDraftField = 'persona' | 'tone' | 'greeting' | 'exampleDialogue'

export interface AiDraftRequest {
  field: AiDraftField
  /** 已知的名字（可能还没填） */
  name: string
  /** 已写的内容（AI 要接着它写，而不是另起一套） */
  current: string
}

/** AI 辅助的结果：`configured=false` 表示"接口都没配"，界面据此置灰并引导 */
export type AiDraftResult =
  | { ok: true; configured: true; text: string }
  | { ok: false; configured: boolean; error: string }

/**
 * 拼给模型的提示词。
 * 刻意把"不许编官方台词"写进 system：这是二创工具，AI 不该把原作台词当成角色设定输出。
 */
export function buildAiDraftPrompt(request: AiDraftRequest): { system: string; user: string } {
  const name = request.name.trim() === '' ? '这个角色' : request.name.trim()
  const system =
    '你在帮用户写一个原创角色卡（用于本地聊天）。' +
    '要求：只输出正文，不要解释、不要标题、不要markdown标记；' +
    '不要引用任何已有作品里的台词或剧情；用中文，语气自然。'
  const seed = request.current.trim() === '' ? '（还没有写任何内容）' : `已有内容（顺着它写，别推翻）：\n${request.current.trim()}`

  const task: Record<AiDraftField, string> = {
    persona: `请为「${name}」写一段 200~400 字的人设：她是谁、性格、在意什么、说话习惯、和别人相处的方式。分 2~3 段。`,
    tone: `请为「${name}」写 2~3 条说话风格要点（每条一行，不超过 30 字），要具体到能照着写台词。`,
    greeting: `请为「${name}」写一句开场白（不超过 60 字），是她见到用户时说的第一句话，带一点她的性格。`,
    exampleDialogue: `请为「${name}」写 3 轮示例对话，每轮两行，分别以「角色：」和「主人：」开头，体现她的说话风格。`
  }

  return { system, user: `${task[request.field]}\n\n${seed}` }
}
