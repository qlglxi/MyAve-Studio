/**
 * 表情包（Stickers）—— 聊天里唯一被允许的「非语言」表达
 *
 * 为什么需要它：网友聊天没人打字描述动作，情绪全靠语气、标点和贴图。
 * 原来的框架只有纯文本，角色一激动就写「（她笑了）」——正是主人要禁掉的东西。
 * 有了表情包，角色可以「贴一张」来表达，既保留情绪，又不越界。
 *
 * 设计上的三个约束：
 *   1. **不引入任何二进制资源**：仓库里没有图片素材，所以每张贴图就是一个
 *      「文字 + 主题色块」的占位（`color` 只允许令牌名，不许十六进制，
 *      渲染层按令牌换成 var(--myave-*)）。以后要换成真图，加 `src` 字段即可。
 *   2. **词法极窄**：`[sticker:id]`。模型只会这一种写法，解析器只认这一种，
 *      不会把普通的方括号文本误判成贴图。
 *   3. **配给角色**：每个角色一套，`buildStickerPrompt` 只把当前角色那套的 id
 *      告诉模型 —— 免得爱音发祥子的图。
 *
 * 本文件不碰库、不碰 electron，单测直接调。
 */

/** 允许的主题色名（对应 theme/tokens.css 里的令牌，渲染层负责映射） */
export type StickerColor = 'pink' | 'sky' | 'haze' | 'gold' | 'green' | 'danger'

/** 一张贴图 */
export interface StickerItem {
  /** 稳定 id（写进提示词、消息里解析出来的就是它） */
  id: string
  /** 贴图上显示的字（两三个字最像贴图；太多就不像了） */
  label: string
  /** 色块颜色令牌名 */
  color: StickerColor
  /** 可选真实图片路径（现在一律没有；留字段给以后） */
  src?: string
}

/** 一个角色的一整套 */
export interface StickerPack {
  /** 角色 slug（与 characters.slug 对齐） */
  slug: string
  /** 这套的名字（界面标题用） */
  name: string
  items: StickerItem[]
}

/** 词法：`[sticker:id]`，id 只允许小写字母数字与连字符 */
export const STICKER_TOKEN_PATTERN = /\[sticker:([a-z0-9][a-z0-9-]*)\]/g

/** 单条消息里最多认几张贴图（防刷屏） */
export const MAX_STICKERS_PER_MESSAGE = 3

/** id / 标签的长度上限 */
export const STICKER_LIMITS = { id: 32, label: 8, items: 24 } as const

/** 解析后的片段 */
export type StickerSegment =
  | { kind: 'text'; text: string }
  | { kind: 'sticker'; id: string }

/**
 * 把一条消息拆成「文字 / 贴图」片段。
 * 连续的贴图合并成一个片段（渲染成一横排），空白文字片段直接丢掉。
 */
export function parseStickerMessage(content: string): StickerSegment[] {
  const text = typeof content === 'string' ? content : ''
  const segments: StickerSegment[] = []
  let last = 0
  let count = 0
  STICKER_TOKEN_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = STICKER_TOKEN_PATTERN.exec(text)) !== null) {
    if (count >= MAX_STICKERS_PER_MESSAGE) break
    const before = text.slice(last, match.index).trim()
    if (before !== '') segments.push({ kind: 'text', text: before })
    segments.push({ kind: 'sticker', id: match[1] })
    last = match.index + match[0].length
    count += 1
  }
  const rest = text.slice(last).trim()
  if (rest !== '') segments.push({ kind: 'text', text: rest })
  return segments
}

/** 只取 id（去重、保序、限量） */
export function extractStickerIds(content: string): string[] {
  const out: string[] = []
  for (const segment of parseStickerMessage(content)) {
    if (segment.kind !== 'sticker') continue
    if (out.includes(segment.id)) continue
    out.push(segment.id)
  }
  return out
}

/** 一条消息是不是「纯贴图」（渲染时就不画气泡尾巴了） */
export function isStickerOnly(content: string): boolean {
  const segments = parseStickerMessage(content)
  return segments.length > 0 && segments.every((segment) => segment.kind === 'sticker')
}

/** 把 id 换成贴图对象；认不出来就返回 null（渲染层退化成文字） */
export function resolveSticker(packs: readonly StickerPack[], id: string): StickerItem | null {
  for (const pack of packs) {
    const found = pack.items.find((item) => item.id === id)
    if (found) return found
  }
  return null
}

/** 取某角色那套（没有就退回 `common` 那套，再没有就空数组） */
export function packFor(packs: readonly StickerPack[], slug: string): StickerPack | null {
  return packs.find((pack) => pack.slug === slug) ?? packs.find((pack) => pack.slug === 'common') ?? null
}

/**
 * 拼「表情包用法」段落。
 * 只在当前角色确实有贴图时才产出内容 —— 空着就别说话，别教育模型。
 */
export function buildStickerPrompt(packs: readonly StickerPack[], slug: string): string {
  const pack = packFor(packs, slug)
  if (pack === null || pack.items.length === 0) return ''
  const roster = pack.items.map((item) => `[sticker:${item.id}] ${item.label}`).join('；')
  return [
    '【表情包】',
    `你可以贴图，写法就是 \`[sticker:id]\`，一条消息最多 ${MAX_STICKERS_PER_MESSAGE} 张。`,
    `你手上有这些：${roster}。`,
    '用它的场合：情绪比字更清楚的时候（笑到打滚、无语、想撒娇、被戳中）。' +
      '一条消息里可以「一句话 + 一张图」，也可以只发一张图——只发图的时候，那张图就是你的全部反应，别再加解释。' +
      '不要每句都贴，三句话里挑一句就够；也不要贴完图再描述「我发了一张……」。'
  ].join('\n')
}

// ---------------------------------------------------------------------------
// 默认贴图包：按角色性格配，措辞尽量贴原作口癖
// ---------------------------------------------------------------------------

/** 人人都有的那套（兜底 + 梗） */
const COMMON_PACK: StickerPack = {
  slug: 'common',
  name: '通用',
  items: [
    { id: 'ok', label: '好', color: 'sky' },
    { id: 'laugh', label: '笑死', color: 'pink' },
    { id: 'dunno', label: '不知道', color: 'haze' },
    { id: 'cry', label: '哭', color: 'danger' },
    { id: 'late', label: '要迟到了', color: 'gold' },
    { id: 'bye', label: '先溜了', color: 'green' }
  ]
}

/**
 * 十个角色一人一套。
 * 性格对应关系：灯=沉默/词穷、爱音=嘴硬/嗨、乐奈=野性/食物、爽世=礼貌刀、
 * 立希=暴躁/别扭、祥子=贵气/命令、睦=面无表情、初华=温柔/营业、
 * 海铃=冷静/毒舌、若麦=骚包/自恋。
 */
export const DEFAULT_STICKER_PACKS: readonly StickerPack[] = [
  COMMON_PACK,
  {
    slug: 'tomori',
    name: '灯',
    items: [
      { id: 'tomori-pause', label: '……', color: 'haze' },
      { id: 'tomori-note', label: '记一下', color: 'sky' },
      { id: 'tomori-thanks', label: '谢谢', color: 'pink' },
      { id: 'tomori-hard', label: '难', color: 'danger' }
    ]
  },
  {
    slug: 'anon',
    name: '爱音',
    items: [
      { id: 'anon-happy', label: '嘿嘿', color: 'pink' },
      { id: 'anon-strong', label: '我超强', color: 'sky' },
      { id: 'anon-wait', label: '等一下嘛', color: 'gold' },
      { id: 'anon-tease', label: '真的假的', color: 'haze' },
      { id: 'anon-sulk', label: '哼', color: 'danger' }
    ]
  },
  {
    slug: 'rana',
    name: '乐奈',
    items: [
      { id: 'rana-food', label: '要吃', color: 'gold' },
      { id: 'rana-sleep', label: '困', color: 'haze' },
      { id: 'rana-strum', label: '来弹', color: 'green' },
      { id: 'rana-bored', label: '无聊', color: 'sky' }
    ]
  },
  {
    slug: 'soyo',
    name: '爽世',
    items: [
      { id: 'soyo-smile', label: '呵呵', color: 'gold' },
      { id: 'soyo-fine', label: '没关系', color: 'haze' },
      { id: 'soyo-sure', label: '当然可以', color: 'sky' },
      { id: 'soyo-quiet', label: '……', color: 'danger' }
    ]
  },
  {
    slug: 'taki',
    name: '立希',
    items: [
      { id: 'taki-shut', label: '吵死了', color: 'danger' },
      { id: 'taki-practice', label: '练习', color: 'sky' },
      { id: 'taki-hmph', label: '哼', color: 'haze' },
      { id: 'taki-fine', label: '随你', color: 'green' }
    ]
  },
  {
    slug: 'sakiko',
    name: '祥子',
    items: [
      { id: 'sakiko-sigh', label: '叹气', color: 'haze' },
      { id: 'sakiko-do', label: '那就做', color: 'gold' },
      { id: 'sakiko-drop', label: '没空', color: 'danger' },
      { id: 'sakiko-good', label: '不错', color: 'sky' }
    ]
  },
  {
    slug: 'mutsumi',
    name: '睦',
    items: [
      { id: 'mutsumi-blank', label: '……', color: 'haze' },
      { id: 'mutsumi-yes', label: '嗯', color: 'sky' },
      { id: 'mutsumi-plant', label: '黄瓜', color: 'green' },
      { id: 'mutsumi-no', label: '不行', color: 'danger' }
    ]
  },
  {
    slug: 'uika',
    name: '初华',
    items: [
      { id: 'uika-smile', label: '在的', color: 'gold' },
      { id: 'uika-hug', label: '抱抱', color: 'pink' },
      { id: 'uika-work', label: '在忙', color: 'haze' },
      { id: 'uika-proud', label: '骄傲', color: 'sky' }
    ]
  },
  {
    slug: 'umiri',
    name: '海铃',
    items: [
      { id: 'umiri-cool', label: '行', color: 'sky' },
      { id: 'umiri-dry', label: '这样啊', color: 'haze' },
      { id: 'umiri-nope', label: '不干', color: 'danger' },
      { id: 'umiri-bass', label: '贝斯', color: 'green' }
    ]
  },
  {
    slug: 'nyamu',
    name: '若麦',
    items: [
      { id: 'nyamu-love', label: '爱了', color: 'pink' },
      { id: 'nyamu-cute', label: '可爱吧', color: 'gold' },
      { id: 'nyamu-meh', label: '没劲', color: 'haze' },
      { id: 'nyamu-shot', label: '来一张', color: 'sky' }
    ]
  }
]

/** 校验一个贴图 id（导入自定义包时用） */
export function sanitizeStickerId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim().toLowerCase()
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(text) ? text : null
}

/** 校验整套包：非法条目直接丢，不整体报错（贴图是锦上添花，不该拖垮聊天） */
export function sanitizeStickerPacks(input: unknown): StickerPack[] {
  if (!Array.isArray(input)) return DEFAULT_STICKER_PACKS.map((pack) => ({ ...pack, items: [...pack.items] }))
  const out: StickerPack[] = []
  for (const raw of input) {
    if (typeof raw !== 'object' || raw === null) continue
    const record = raw as Record<string, unknown>
    const slug = typeof record.slug === 'string' ? record.slug.trim().toLowerCase() : ''
    if (slug === '') continue
    const itemsRaw = Array.isArray(record.items) ? record.items : []
    const items: StickerItem[] = []
    for (const itemRaw of itemsRaw) {
      if (typeof itemRaw !== 'object' || itemRaw === null) continue
      const item = itemRaw as Record<string, unknown>
      const id = sanitizeStickerId(item.id)
      const label = typeof item.label === 'string' ? item.label.trim().slice(0, STICKER_LIMITS.label) : ''
      if (id === null || label === '') continue
      const color = (['pink', 'sky', 'haze', 'gold', 'green', 'danger'] as StickerColor[]).includes(
        item.color as StickerColor
      )
        ? (item.color as StickerColor)
        : 'sky'
      const src = typeof item.src === 'string' && item.src.trim() !== '' ? item.src.trim() : undefined
      items.push(src === undefined ? { id, label, color } : { id, label, color, src })
      if (items.length >= STICKER_LIMITS.items) break
    }
    if (items.length === 0) continue
    out.push({ slug, name: typeof record.name === 'string' && record.name.trim() !== '' ? record.name.trim() : slug, items })
  }
  return out.length > 0 ? out : DEFAULT_STICKER_PACKS.map((pack) => ({ ...pack, items: [...pack.items] }))
}
