/**
 * 提示词工坊的契约与核心算法（P5-T04「创作协助」的落地版）
 *
 * 来源：`comfy-workbench/docs/prompt-workshop-spec.md` + 同目录 `ai-context/02-contracts.ts`。
 * 两份冲突时按规格书自己写明的规矩，以 `ai-context/` 为准（本文件已按那三处修正写过）。
 *
 * 一句话：**让不认识英文 tag 的人，靠点选拼出一条能出图的提示词。**
 *
 * 三条硬约束（改这个文件之前先读一遍）：
 *   1. `compose()` 是**纯函数**：不读 DOM、不发网络、不读时间、不取随机数。
 *      同样的输入永远同样的输出 —— 否则配方卡的往返和快照测试全都不作数。
 *   2. 程序**不替用户删东西**。互斥词命中时两条都留在输出里，只报一条 EXCLUDED，
 *      让用户自己决定删哪个；超长时也报 OVERLENGTH，不静默截。
 *   3. 词库非法要**抛错**，不许半死不活地跑 —— 一份坏词库比没词库更难查。
 *
 * 本文件不 import electron、不碰 fs，单元自检能直接调。
 */

/** 六个轴；**这个数组的顺序就是最终拼接顺序**，不是随便排的 */
export const PROMPT_AXES = ['subject', 'action', 'scene', 'lighting', 'camera', 'style'] as const
export type PromptAxis = (typeof PROMPT_AXES)[number]

/** 轴的中文名与一句说明（界面直接用） */
export const PROMPT_AXIS_TEXT: Record<PromptAxis, { title: string; hint: string }> = {
  subject: { title: '主体', hint: '画的是谁 / 什么' },
  action: { title: '动作', hint: '在做什么、什么姿态' },
  scene: { title: '场景', hint: '在哪、环境是什么' },
  lighting: { title: '光线', hint: '光怎么打、什么氛围' },
  camera: { title: '镜头', hint: '视角、构图、景别' },
  style: { title: '风格', hint: '画风、画质、媒介' }
}

/** 一条词条 */
export interface PromptTerm {
  /** 全局唯一，格式 `<axis>.<snake_case>` */
  id: string
  axis: PromptAxis
  /** 中文名（搜索会命中它） */
  zh: string
  /** 送进提示词的英文原文；允许空串（"无"这类占位） */
  en: string
  /** 默认 1.0；不等于 1 时才由 compose 决定加不加权重语法 */
  weight?: number
  /** 额外的中文搜索词 */
  aliases?: string[]
  /** 互斥的 term id（双向生效） */
  excludes?: string[]
  /** 给用户看的一句提示 */
  note?: string
  /** `['anime']` / `['realistic']`；空 = 通用 */
  targets?: string[]
  /**
   * 只该出现在负面提示词里的词（lowres / bad hands 这类）。
   * 这是对规格书的一个小扩展：规格书说"负向复用同一套词条、不另建词库"，
   * 但没解决"正向面板里混进 lowres"的问题，所以加了这个可选字段。
   * 正向面板不显示它，负向面板才显示。
   */
  negativeOnly?: boolean
}

/** 词库 */
export interface PromptLibrary {
  /** 词库版本（配方卡将来要按它对版本） */
  version: string
  terms: PromptTerm[]
}

/** 用户点中的一项 */
export interface SelectionItem {
  termId: string
  axis: PromptAxis
  /** 覆盖词条自带权重；不填就用词条的 */
  weight?: number
}

export type WeightSyntax = 'a1111' | 'comfy' | 'none'

export interface ComposeOptions {
  /** 权重写法。默认 a1111（`(term:1.1)`） */
  weightSyntax?: WeightSyntax
  /** 同一个英文串是否去重。默认 true */
  dedupe?: boolean
  /** 正/负提示词各自的最大字符数。默认 1500 */
  maxChars?: number
}

export interface ComposeInput {
  selection: SelectionItem[]
  negative?: SelectionItem[]
  /** 用户自己写的话，原样拼在最前面，不做任何改写 */
  freeText?: string
  negativeFreeText?: string
  opts?: ComposeOptions
}

/** 回填给界面看的"中文 → 英文"对应关系（这是教育价值，不是调试信息） */
export interface ResolvedTerm {
  termId: string
  axis: PromptAxis
  zh: string
  en: string
  weight: number
}

/**
 * 只有四种警告（规格书 §4 列的第五种 `EMPTY_AXIS` 已按 ai-context 删掉：
 * "哪一轴是空的"是界面关心的事，不进契约）。
 */
export type ComposeWarning =
  | { code: 'EXCLUDED'; a: string; b: string }
  | { code: 'DUPLICATE'; termId: string }
  | { code: 'OVERLENGTH'; limit: number; actual: number }
  | { code: 'UNKNOWN_TERM'; termId: string }

export interface ComposeOutput {
  positive: string
  negative: string
  resolved: ResolvedTerm[]
  /** 负向部分的回填（界面要能分别显示两栏） */
  negativeResolved: ResolvedTerm[]
  warnings: ComposeWarning[]
  truncated: boolean
}

/** 默认值集中放这儿，界面和测试都引这一份 */
export const COMPOSE_DEFAULTS = {
  weightSyntax: 'a1111' as WeightSyntax,
  dedupe: true,
  maxChars: 1500
} as const

/** 超过这个长度就该提醒"可能超过模型的 77 token 上限"（软提示，不硬拦） */
export const SOFT_TOKEN_HINT_CHARS = 240

/* ── 词库校验 ──────────────────────────────────────────────── */

function isAxis(value: unknown): value is PromptAxis {
  return typeof value === 'string' && (PROMPT_AXES as readonly string[]).includes(value)
}

/**
 * 校验词库；不合法就抛错（带着具体是哪一条、哪个字段）。
 *
 * 为什么要抛而不是"跳过坏词条"：坏词条被静默跳过时，用户选中的 id 会在
 * compose 里变成 UNKNOWN_TERM，界面看起来像"点了没反应"，比启动就报错难查得多。
 */
export function validateLibrary(input: unknown): PromptLibrary {
  if (typeof input !== 'object' || input === null) throw new Error('词库不是对象')
  const raw = input as Record<string, unknown>
  if (!Array.isArray(raw.terms)) throw new Error('词库缺少 terms 数组')

  const seen = new Set<string>()
  const terms: PromptTerm[] = raw.terms.map((item, index) => {
    if (typeof item !== 'object' || item === null) throw new Error(`第 ${index + 1} 条词条不是对象`)
    const term = item as Record<string, unknown>
    const id = typeof term.id === 'string' ? term.id.trim() : ''
    if (id === '') throw new Error(`第 ${index + 1} 条词条缺 id`)
    if (seen.has(id)) throw new Error(`词条 id 重复：${id}`)
    seen.add(id)
    if (!isAxis(term.axis)) throw new Error(`词条 ${id} 的 axis 不是六个轴之一：${String(term.axis)}`)
    if (typeof term.zh !== 'string' || term.zh.trim() === '') throw new Error(`词条 ${id} 缺中文名 zh`)
    if (typeof term.en !== 'string') throw new Error(`词条 ${id} 的 en 必须是字符串（可以是空串）`)
    if (term.weight !== undefined && (typeof term.weight !== 'number' || !Number.isFinite(term.weight))) {
      throw new Error(`词条 ${id} 的 weight 不是数字`)
    }
    return {
      id,
      axis: term.axis,
      zh: term.zh.trim(),
      en: term.en,
      weight: typeof term.weight === 'number' ? term.weight : undefined,
      aliases: Array.isArray(term.aliases) ? (term.aliases.filter((x) => typeof x === 'string') as string[]) : undefined,
      excludes: Array.isArray(term.excludes) ? (term.excludes.filter((x) => typeof x === 'string') as string[]) : undefined,
      note: typeof term.note === 'string' ? term.note : undefined,
      targets: Array.isArray(term.targets) ? (term.targets.filter((x) => typeof x === 'string') as string[]) : undefined,
      negativeOnly: term.negativeOnly === true ? true : undefined
    }
  })

  return { version: typeof raw.version === 'string' ? raw.version : '1', terms }
}

/* ── 搜索 ──────────────────────────────────────────────────── */

/**
 * 中文名 / 英文名 / 别名 三个字段都搜，不区分大小写。
 * 空查询返回全部（界面自己决定要不要显示）。
 */
export function searchTerms(terms: PromptTerm[], query: string): PromptTerm[] {
  const keyword = query.trim().toLowerCase()
  if (keyword === '') return terms
  return terms.filter((term) => {
    if (term.zh.toLowerCase().includes(keyword)) return true
    if (term.en.toLowerCase().includes(keyword)) return true
    return (term.aliases ?? []).some((alias) => alias.toLowerCase().includes(keyword))
  })
}

/* ── 权重语法 ──────────────────────────────────────────────── */

/** 权重保留两位、去掉多余的 0（1.10 → 1.1，1.00 → 1） */
function formatWeight(weight: number): string {
  return String(Number(weight.toFixed(2)))
}

function wrapWeight(text: string, weight: number, syntax: WeightSyntax): string {
  if (syntax === 'none') return text
  if (Number(weight.toFixed(2)) === 1) return text
  return `(${text}:${formatWeight(weight)})`
}

/* ── 核心：compose ─────────────────────────────────────────── */

interface Token {
  termId: string
  axis: PromptAxis
  text: string
}

interface SideResult {
  text: string
  resolved: ResolvedTerm[]
  warnings: ComposeWarning[]
  truncated: boolean
}

function composeSide(
  items: SelectionItem[],
  freeText: string | undefined,
  index: Map<string, PromptTerm>,
  opts: Required<ComposeOptions>
): SideResult {
  const warnings: ComposeWarning[] = []

  /*
   * 排序：轴间按 PROMPT_AXES 的固定顺序，轴内保持 items 里的先后。
   * 这样 selection 数组本身的顺序不影响结果 —— 配方卡换个人手写也拼得一样。
   *
   * 先按轴分桶再输出，而不是「外层走六个轴、内层扫一遍 items」：
   * 后者会把同一个未知 id 在六个轴上各报一次 UNKNOWN_TERM（界面会冒出六条一样的提示）。
   */
  const buckets: Record<PromptAxis, SelectionItem[]> = {
    subject: [],
    action: [],
    scene: [],
    lighting: [],
    camera: [],
    style: []
  }
  const unknown = new Set<string>()
  for (const item of items) {
    const term = index.get(item.termId)
    if (!term) {
      if (!unknown.has(item.termId)) {
        unknown.add(item.termId)
        warnings.push({ code: 'UNKNOWN_TERM', termId: item.termId })
      }
      continue
    }
    // 以词条的 axis 为准，不信 selection 里带的（配方卡可能是手写的）
    buckets[term.axis].push(item)
  }

  const ordered: ResolvedTerm[] = []
  for (const axis of PROMPT_AXES) {
    for (const item of buckets[axis]) {
      const term = index.get(item.termId)
      if (!term) continue
      ordered.push({
        termId: term.id,
        axis: term.axis,
        zh: term.zh,
        en: term.en,
        weight: typeof item.weight === 'number' ? item.weight : (term.weight ?? 1)
      })
    }
  }

  // 去重：同一个 en 串只出现一次。dedupe=false 时不去重，但真丢掉才报 DUPLICATE。
  const seenEn = new Set<string>()
  const kept: ResolvedTerm[] = []
  for (const term of ordered) {
    const key = term.en.trim().toLowerCase()
    if (key === '') {
      kept.push(term)
      continue
    }
    if (seenEn.has(key)) {
      if (opts.dedupe) {
        warnings.push({ code: 'DUPLICATE', termId: term.termId })
        continue
      }
      // 没去重：两条都在输出里，这种情况不算 DUPLICATE
      kept.push(term)
      continue
    }
    seenEn.add(key)
    kept.push(term)
  }

  // 拼 token（空 en 的词条不占位）
  let tokens: Token[] = kept
    .filter((term) => term.en.trim() !== '')
    .map((term) => ({ termId: term.termId, axis: term.axis, text: wrapWeight(term.en, term.weight, opts.weightSyntax) }))

  const head = typeof freeText === 'string' && freeText.trim() !== '' ? [freeText] : []
  const join = (list: Token[]): string => [...head, ...list.map((token) => token.text)].join(', ')

  let text = join(tokens)
  let truncated = false

  if (text.length > opts.maxChars) {
    const actual = text.length
    // 从最后一个轴开始撤，先撤风格、最后才动主体 —— 主体的信息最贵
    for (let i = PROMPT_AXES.length - 1; i >= 0 && text.length > opts.maxChars; i -= 1) {
      const axis = PROMPT_AXES[i]
      while (text.length > opts.maxChars) {
        let lastIndex = -1
        for (let j = tokens.length - 1; j >= 0; j -= 1) {
          if (tokens[j].axis === axis) {
            lastIndex = j
            break
          }
        }
        if (lastIndex < 0) break
        tokens.splice(lastIndex, 1)
        text = join(tokens)
      }
    }
    // 只剩 freeText 还超长：这时候没别的可撤，只能硬切（已经报了 OVERLENGTH，不算静默）
    if (text.length > opts.maxChars) text = text.slice(0, opts.maxChars).trimEnd()
    truncated = true
    warnings.push({ code: 'OVERLENGTH', limit: opts.maxChars, actual })
  }

  // 回填只报**真的进了输出**的那些（被截断掉的不该还挂在界面上）
  const alive = new Set(tokens.map((token) => token.termId))
  const resolved = kept.filter((term) => term.en.trim() === '' || alive.has(term.termId))

  return { text, resolved, warnings, truncated }
}

/**
 * 把点选拼成提示词。**纯函数**。
 *
 * 规则全在规格书 §4，这里逐条对应：
 *   1. 纯函数 —— 不读时间/随机/网络；
 *   2. 轴内保序、轴间定序；
 *   3. weightSyntax 为 a1111/comfy 且权重 ≠ 1 时输出 `(en:1.1)`，等于 1 时不加括号；
 *   4. 同一 en 串去重；
 *   5. 互斥双向检查，**两条都保留**，只报 EXCLUDED；
 *   6. freeText 原样拼最前，不翻译不改写；
 *   7. 超长从最后一个轴开始截断，报 OVERLENGTH，置 truncated；
 *   8. resolved 回填。
 */
export function compose(input: ComposeInput, library: PromptLibrary): ComposeOutput {
  const opts = {
    weightSyntax: input.opts?.weightSyntax ?? COMPOSE_DEFAULTS.weightSyntax,
    dedupe: input.opts?.dedupe ?? COMPOSE_DEFAULTS.dedupe,
    maxChars: Math.max(60, input.opts?.maxChars ?? COMPOSE_DEFAULTS.maxChars)
  }

  const index = new Map(library.terms.map((term) => [term.id, term]))

  const positive = composeSide(input.selection ?? [], input.freeText, index, opts)
  const negative = composeSide(input.negative ?? [], input.negativeFreeText, index, opts)

  const warnings: ComposeWarning[] = [...positive.warnings]

  /*
   * 互斥检查（双向）：命中时两条都留在输出里，只报一条。
   * 用排序后的 key 去重，避免 A-B / B-A 报两遍。
   */
  const picked = new Set((input.selection ?? []).map((item) => item.termId))
  const reported = new Set<string>()
  for (const item of input.selection ?? []) {
    const term = index.get(item.termId)
    if (!term?.excludes) continue
    for (const otherId of term.excludes) {
      if (!picked.has(otherId)) continue
      const key = [term.id, otherId].sort().join('|')
      if (reported.has(key)) continue
      reported.add(key)
      warnings.push({ code: 'EXCLUDED', a: term.id, b: otherId })
    }
  }

  return {
    positive: positive.text,
    negative: negative.text,
    resolved: positive.resolved,
    negativeResolved: negative.resolved,
    warnings,
    truncated: positive.truncated || negative.truncated
  }
}

/** 警告翻成人话（界面直接显示；带上"该怎么办"） */
export function describeWarning(warning: ComposeWarning, library: PromptLibrary): string {
  const name = (id: string): string => library.terms.find((term) => term.id === id)?.zh ?? id
  switch (warning.code) {
    case 'EXCLUDED':
      return `「${name(warning.a)}」和「${name(warning.b)}」是互斥的，同时选会互相拉扯 —— 建议删掉一个。`
    case 'DUPLICATE':
      return `「${name(warning.termId)}」的英文和另一条重复，已只保留一条。`
    case 'OVERLENGTH':
      return `拼出来 ${warning.actual} 个字，超过上限 ${warning.limit}，已从最后一个轴（风格）开始撤掉多余的词。`
    case 'UNKNOWN_TERM':
      return `词库里找不到 ${warning.termId}（多半是词库版本不一致），这一条被跳过了。`
    default:
      return '这条提示词有个说不清的问题。'
  }
}

/* ── 配方卡 ────────────────────────────────────────────────── */

/** 配方卡的 schema 标记；读到自己不认识的版本要明确报错，不许静默吞 */
export const RECIPE_SCHEMA = 'myave.prompt-recipe/1'

export interface PromptRecipe {
  schema: string
  id: string
  name: string
  selection: SelectionItem[]
  freeText: string
  negative: SelectionItem[]
  negativeFreeText: string
  createdAt: string
  stats: { uses: number; liked: boolean }
}

/**
 * 导出一张配方卡（字符串）。
 *
 * 字段顺序写死在这里，`export → import → export` 才能逐字节等价。
 * `id` / `createdAt` 是调用方给的（compose 是纯函数，不碰时间）。
 */
export function exportRecipe(recipe: PromptRecipe): string {
  const ordered: PromptRecipe = {
    schema: RECIPE_SCHEMA,
    id: recipe.id,
    name: recipe.name,
    selection: recipe.selection.map((item) => ({
      termId: item.termId,
      axis: item.axis,
      weight: typeof item.weight === 'number' ? item.weight : 1
    })),
    freeText: recipe.freeText,
    negative: recipe.negative.map((item) => ({
      termId: item.termId,
      axis: item.axis,
      weight: typeof item.weight === 'number' ? item.weight : 1
    })),
    negativeFreeText: recipe.negativeFreeText,
    createdAt: recipe.createdAt,
    stats: { uses: recipe.stats.uses, liked: recipe.stats.liked }
  }
  return JSON.stringify(ordered, null, 2)
}

/**
 * 读一张配方卡。看不懂的版本 / 缺字段一律抛错并说清原因。
 *
 * 这里刻意不"尽力修复"：配方卡是可以发给别人的东西，静默修补会让两边
 * 对同一张卡的理解悄悄分叉，比直接报错难查得多。
 */
export function importRecipe(raw: string): PromptRecipe {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('这个文件不是合法的 JSON')
  }
  if (typeof parsed !== 'object' || parsed === null) throw new Error('配方卡不是一个对象')
  const data = parsed as Record<string, unknown>

  if (typeof data.schema !== 'string') throw new Error('配方卡缺少 schema 字段')
  if (data.schema !== RECIPE_SCHEMA) {
    throw new Error(`不认识的配方卡版本：${data.schema}（这个版本只认 ${RECIPE_SCHEMA}）`)
  }
  if (typeof data.id !== 'string' || data.id === '') throw new Error('配方卡缺少 id')
  if (typeof data.createdAt !== 'string' || data.createdAt === '') throw new Error('配方卡缺少 createdAt')

  const readItems = (value: unknown, field: string): SelectionItem[] => {
    if (value === undefined) return []
    if (!Array.isArray(value)) throw new Error(`配方卡的 ${field} 必须是数组`)
    return value.map((item, index) => {
      if (typeof item !== 'object' || item === null) throw new Error(`配方卡 ${field} 第 ${index + 1} 项不是对象`)
      const row = item as Record<string, unknown>
      if (typeof row.termId !== 'string' || row.termId === '') {
        throw new Error(`配方卡 ${field} 第 ${index + 1} 项缺 termId`)
      }
      if (!isAxis(row.axis)) throw new Error(`配方卡 ${field} 第 ${index + 1} 项的 axis 不合法`)
      return {
        termId: row.termId,
        axis: row.axis,
        weight: typeof row.weight === 'number' && Number.isFinite(row.weight) ? row.weight : 1
      }
    })
  }

  const stats = typeof data.stats === 'object' && data.stats !== null ? (data.stats as Record<string, unknown>) : {}

  return {
    schema: RECIPE_SCHEMA,
    id: data.id,
    name: typeof data.name === 'string' ? data.name : '未命名配方',
    selection: readItems(data.selection, 'selection'),
    freeText: typeof data.freeText === 'string' ? data.freeText : '',
    negative: readItems(data.negative, 'negative'),
    negativeFreeText: typeof data.negativeFreeText === 'string' ? data.negativeFreeText : '',
    createdAt: data.createdAt,
    stats: {
      uses: typeof stats.uses === 'number' ? stats.uses : 0,
      liked: stats.liked === true
    }
  }
}
