/**
 * 世界书（Worldbook / Lorebook）—— 契约、校验、触发与预算
 *
 * 这一层要解决的是「设定该出现时才出现」：上下文有限，全塞进去既贵又容易串戏。
 * 所以条目分两种：
 *   · constant  —— 常驻（默认背景：世界观、乐队编制、关键事件），每次都在；
 *   · selective —— 关键词触发（只在这轮真的聊到某个话题时才挂上）。
 *
 * 三条规矩（与仓库其它模块一致）：
 *   1. **错误精确到字段**：校验失败要说清是哪条的哪个字段，界面据此把红字贴到输入框下面；
 *   2. **有预算上限**：世界书合计最多 `MAX_WORLDBOOK_TOKENS`，按 order 从小到大装，
 *      装不下的条目**明说被丢掉**（返回 `dropped`），不静默截半句话；
 *   3. **触发词要收窄**：太宽的词（学校 / 音乐 / 我们）会让整本书每轮都在加载 ——
 *      校验时对这类词给出 `field:'keys'` 的提醒，但仍然允许存（主人说了算）。
 *
 * 本文件不碰库、不碰 electron、不碰网络，单测直接调。
 */
import { estimateTokens } from './tokens'

/** 条目模式：常驻 / 关键词触发 */
export type WorldbookMode = 'constant' | 'selective'

/** 一条世界书条目 */
export interface WorldbookEntry {
  /** 稳定 id（导入导出用；新建时由界面给一个 slug 样的串） */
  id: string
  /** 条目名（给主人看的，也会作为小标题拼进提示词） */
  name: string
  /** 触发词（selective 用；constant 条目里留空数组） */
  keys: string[]
  /** 正文（真正拼进提示词的东西） */
  content: string
  mode: WorldbookMode
  /** 插入顺序：越小越靠前（默认背景 10/20/30…，触发条目 100+） */
  order: number
  /** 是否启用（关掉的条目保留但不参与拼装） */
  enabled: boolean
}

/** 一整本书 */
export interface WorldbookBook {
  version: 1
  entries: WorldbookEntry[]
}

/** 字段上限（超了直接报字段，不偷偷截断） */
export const WORLDBOOK_LIMITS = {
  id: 40,
  name: 40,
  content: 1200,
  keys: 12,
  keyLength: 24,
  entries: 80
} as const

/** 世界书合计最多占多少 token（估算口径，见 shared/tokens.ts） */
export const MAX_WORLDBOOK_TOKENS = 900

/** 触发扫描看最近几条消息（含本次用户输入） */
export const WORLDBOOK_SCAN_MESSAGES = 6

/**
 * 太宽的触发词：命中率接近 100%，等于把整个世界书常驻。
 * 只提醒、不拦（主人可以用 `field:'keys'` 对应的黄字提示自己改）。
 */
export const WIDE_KEYS = [
  '我',
  '你',
  '她',
  '他',
  '我们',
  '学校',
  '音乐',
  '乐队',
  'live',
  'バンド',
  '今天',
  '什么',
  '怎么'
] as const

/** 校验结果：失败时带上具体字段（`entries[i].keys` 这种路径） */
export type WorldbookValidation =
  | { ok: true; value: WorldbookEntry }
  | { ok: false; field: string; error: string }

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

/** id：小写字母数字与连字符，2~40 位 */
export function sanitizeWorldbookId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim().toLowerCase()
  return /^[a-z0-9][a-z0-9_-]{1,39}$/.test(text) ? text : null
}

/** 触发词：去空白、去重、丢掉空串、单条不超过上限 */
export function sanitizeKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const key = item.trim()
    if (key === '') continue
    const clipped = key.length > WORLDBOOK_LIMITS.keyLength ? key.slice(0, WORLDBOOK_LIMITS.keyLength) : key
    const low = clipped.toLowerCase()
    if (seen.has(low)) continue
    seen.add(low)
    out.push(clipped)
    if (out.length >= WORLDBOOK_LIMITS.keys) break
  }
  return out
}

/**
 * 校验一条条目。错误精确到字段：
 *   { ok:false, field:'content', error:'正文不能为空' }
 */
export function validateWorldbookEntry(input: unknown, index = 0): WorldbookValidation {
  const at = index >= 0 ? `entries[${index}]` : 'entry'
  const raw = asRecord(input)
  if (!raw) return { ok: false, field: at, error: '世界书条目应该是一个对象' }

  const id = sanitizeWorldbookId(raw.id)
  if (id === null) {
    return {
      ok: false,
      field: `${at}.id`,
      error: 'id 只能用小写字母、数字、连字符或下划线，2~40 位（例如 world-stage / ri-ng）'
    }
  }

  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (name === '') return { ok: false, field: `${at}.name`, error: '条目名不能为空' }
  if (name.length > WORLDBOOK_LIMITS.name) {
    return { ok: false, field: `${at}.name`, error: `条目名最多 ${WORLDBOOK_LIMITS.name} 个字` }
  }

  const content = typeof raw.content === 'string' ? raw.content.trim() : ''
  if (content === '') return { ok: false, field: `${at}.content`, error: '正文不能为空（这条要拼进提示词的）' }
  if (content.length > WORLDBOOK_LIMITS.content) {
    return {
      ok: false,
      field: `${at}.content`,
      error: `正文最多 ${WORLDBOOK_LIMITS.content} 个字（现在 ${content.length}）`
    }
  }

  const modeRaw = typeof raw.mode === 'string' ? raw.mode.trim() : 'selective'
  if (modeRaw !== 'constant' && modeRaw !== 'selective') {
    return { ok: false, field: `${at}.mode`, error: '模式只能是 constant（常驻）或 selective（关键词触发）' }
  }

  const keys = sanitizeKeys(raw.keys)
  if (modeRaw === 'selective' && keys.length === 0) {
    return { ok: false, field: `${at}.keys`, error: '关键词触发的条目至少要有一个触发词，否则它永远不会出现' }
  }

  const orderRaw = raw.order
  const order =
    typeof orderRaw === 'number' && Number.isFinite(orderRaw)
      ? Math.trunc(orderRaw)
      : typeof orderRaw === 'string' && orderRaw.trim() !== '' && Number.isFinite(Number(orderRaw))
        ? Math.trunc(Number(orderRaw))
        : 100

  const enabled = raw.enabled === undefined ? true : raw.enabled !== false

  return { ok: true, value: { id, name, keys, content, mode: modeRaw, order, enabled } }
}

/** 校验一整本书（默认背景 + 用户添加的都走这里） */
export type WorldbookBookValidation =
  | { ok: true; value: WorldbookEntry[] }
  | { ok: false; field: string; error: string }

export function validateWorldbookBook(input: unknown): WorldbookBookValidation {
  const list = Array.isArray(input) ? input : asRecord(input)?.entries
  if (!Array.isArray(list)) {
    return { ok: false, field: 'entries', error: '世界书应该是一个条目数组（或者 { entries: [...] }）' }
  }
  if (list.length > WORLDBOOK_LIMITS.entries) {
    return { ok: false, field: 'entries', error: `世界书最多 ${WORLDBOOK_LIMITS.entries} 条（现在 ${list.length}）` }
  }
  const out: WorldbookEntry[] = []
  const seen = new Set<string>()
  for (let index = 0; index < list.length; index += 1) {
    const result = validateWorldbookEntry(list[index], index)
    if (!result.ok) return result
    const entry = result.value
    if (seen.has(entry.id)) {
      return { ok: false, field: `entries[${index}].id`, error: `id 重复了：${entry.id}（每条要有自己的 id）` }
    }
    seen.add(entry.id)
    out.push(entry)
  }
  return { ok: true, value: out }
}

/** 命中的条目 + 命中理由（哪条消息、哪个词），方便界面/日志说明「为什么挂上了」 */
export interface WorldbookHit {
  entry: WorldbookEntry
  /** constant = 常驻；否则是命中的触发词 */
  reason: string
}

/**
 * 算命中：常驻全上；selective 拿 keys 去扫 `texts`（不区分大小写，包含即算）。
 * 返回按 order 升序、order 相同按原顺序，稳定可复现。
 */
export function matchWorldbook(entries: readonly WorldbookEntry[], texts: readonly string[]): WorldbookHit[] {
  const haystack = texts.join('\n').toLowerCase()
  const hits: WorldbookHit[] = []
  entries.forEach((entry) => {
    if (!entry.enabled) return
    if (entry.mode === 'constant') {
      hits.push({ entry, reason: '常驻' })
      return
    }
    const key = entry.keys.find((item) => haystack.includes(item.toLowerCase()))
    if (key !== undefined) hits.push({ entry, reason: `命中「${key}」` })
  })
  // 保持稳定排序：order 相同时按原下标
  return hits
    .map((hit, index) => ({ hit, index }))
    .sort((a, b) => a.hit.entry.order - b.hit.entry.order || a.index - b.index)
    .map((item) => item.hit)
}

/** 拼装结果：常驻块 / 触发块 / 用掉的 id / 因预算被丢掉的条目 */
export interface WorldbookBlock {
  /** 常驻段落（拼进系统提示词的开头部分） */
  constantText: string
  /** 触发段落（拼在常驻之后） */
  triggeredText: string
  /** 实际用上的条目 id */
  used: string[]
  /** 因预算被丢掉的条目（明说，不静默截断） */
  dropped: WorldbookEntry[]
  /** 估算 token */
  tokens: number
}

function renderEntry(entry: WorldbookEntry): string {
  return `【${entry.name}】${entry.content}`
}

/**
 * 按预算装世界书。
 * 顺序：先常驻（背景优先），再触发条目；超预算就整条丢弃并记进 `dropped`。
 */
export function buildWorldbookBlock(
  entries: readonly WorldbookEntry[],
  texts: readonly string[],
  budget = MAX_WORLDBOOK_TOKENS
): WorldbookBlock {
  const hits = matchWorldbook(entries, texts)
  const constantLines: string[] = []
  const triggeredLines: string[] = []
  const used: string[] = []
  const dropped: WorldbookEntry[] = []
  let spent = 0

  for (const hit of hits) {
    const line = renderEntry(hit.entry)
    const cost = estimateTokens(line)
    if (spent + cost > budget) {
      dropped.push(hit.entry)
      continue
    }
    spent += cost
    used.push(hit.entry.id)
    if (hit.entry.mode === 'constant') constantLines.push(line)
    else triggeredLines.push(line)
  }

  return {
    constantText: constantLines.join('\n'),
    triggeredText: triggeredLines.join('\n'),
    used,
    dropped,
    tokens: spent
  }
}

// ---------------------------------------------------------------------------
// 默认背景（世界书默认置入的那一本）
// ---------------------------------------------------------------------------

/**
 * 默认世界书：BanG Dream! 的世界底座 + MyGO!!!!! / Ave Mujica 的既定事实。
 *
 * 口径：只写**动画里明确成立的**东西（乐队编制、场所、CRYCHIC 解散这件事、
 * Ave Mujica 的假面世界观）；集数细节、未明说的家庭状况一律不写 —— 那部分归语料库，
 * 归主人自己补，模型不许现编。
 */
export const DEFAULT_WORLDBOOK: WorldbookEntry[] = [
  {
    id: 'world-base',
    name: '世界 · 底座',
    keys: [],
    mode: 'constant',
    order: 10,
    enabled: true,
    content:
      '现代日本，少女乐队盛行的年代。故事围绕两支乐队展开：MyGO!!!!!（摇滚、直面迷惘）与 Ave Mujica（假面剧团式乐队）。' +
      '日常场景包括学校、Live House、练习室、通学路与便利店。没有超能力、没有异世界——所有冲突都是人际与自我认同。'
  },
  {
    id: 'world-places',
    name: '世界 · 场所',
    keys: ['RiNG', 'live house', '练习室', '月ノ森', '月之森', '羽丘', '花咲川', '学校'],
    mode: 'selective',
    order: 20,
    enabled: true,
    content:
      'RiNG：MyGO!!!!! 常驻的 Live House，也是她们练团、打工、碰面的地方。' +
      '羽丘女子学园：灯、爱音等人在读的高中。月ノ森女子学园：大小姐学校，爽世在这里。' +
      '花咲川女子学园：另一所高中，立希、海铃在这条线上。'
  },
  {
    id: 'world-mygo',
    name: 'MyGO!!!!! · 编制',
    keys: ['MyGO', 'mygo', '迷子', '我们的乐队'],
    mode: 'selective',
    order: 30,
    enabled: true,
    content:
      'MyGO!!!!! 五人：高松灯（主唱 / 作词）、千早爱音（吉他）、要乐奈（吉他）、长崎爽世（贝斯）、椎名立希（鼓）。' +
      '乐队名来自灯的说法「迷子のバンド」——一群迷路的人凑在一起，也要往前走。'
  },
  {
    id: 'world-crychic',
    name: 'CRYCHIC · 旧事',
    keys: ['CRYCHIC', '春日影', '解散', '以前那个乐队', '旧乐队'],
    mode: 'selective',
    order: 40,
    enabled: true,
    content:
      'CRYCHIC 是灯、爽世、立希、睦、祥子五人曾经组成的乐队，后来解散了。' +
      '《春日影》是灯写的词、祥子作的曲，成了所有人心里最软也最疼的一首歌。' +
      '这件事是两季所有关系的裂缝起点：有人想挽留，有人选择不再回头。'
  },
  {
    id: 'world-avemujica',
    name: 'Ave Mujica · 假面',
    keys: ['Ave Mujica', 'avemujica', '假面', '舞台', '人偶'],
    mode: 'selective',
    order: 50,
    enabled: true,
    content:
      'Ave Mujica 五人：丰川祥子（键盘 / 主导，舞台名 Oblivionis）、若叶睦（吉他，Mortis）、' +
      '三角初华（吉他主唱，Doloris）、八幡海铃（贝斯，Timoris）、祐天寺若麦（鼓，Amoris）。' +
      '台上是戴面具的人偶剧，台下是各自的账与各自的孤独。'
  },
  {
    id: 'world-member-table',
    name: '人物 · 十人速查',
    keys: ['谁', '关系', '认识', '队友'],
    mode: 'selective',
    order: 60,
    enabled: true,
    content:
      'MyGO!!!!!：高松灯、千早爱音、要乐奈、长崎爽世、椎名立希。' +
      'Ave Mujica：丰川祥子、若叶睦、三角初华、八幡海铃、祐天寺若麦。' +
      '穿两边的线：祥子与睦是 CRYCHIC 旧友；初华与祥子是青梅竹马；海铃与立希熟；若麦与爽世有过交集。'
  }
]

/** 默认背景的 id 集合（界面用来说明「哪些是自带的，删了也能恢复」） */
export const DEFAULT_WORLDBOOK_IDS: readonly string[] = DEFAULT_WORLDBOOK.map((entry) => entry.id)

/** 把任意输入整理成一本可用的书（失败就给默认背景，不让聊天因为世界书坏掉而停摆） */
export function coerceWorldbook(input: unknown): WorldbookEntry[] {
  const parsed = validateWorldbookBook(input)
  return parsed.ok ? parsed.value : DEFAULT_WORLDBOOK.map((entry) => ({ ...entry }))
}
