/**
 * 工作流设计（`comfy-workbench/docs/workflow-spec.md` 的实现）
 *
 * 背景：出图任务原本只接受**用户自己在 ComfyUI 里导出的 API 格式 JSON**。
 * 这条路对没碰过 ComfyUI 前端的人是断的 —— 他不知道 API 格式是什么、
 * 不知道 Save (API Format) 在哪、也不知道七个节点该怎么连。
 *
 * 这个文件把规格书第 3、4 节落成代码：
 *   · `buildWorkflow()`  从零生成一份**最小可用的文生图图**（7 个节点）；
 *   · `applyDesign()`    把表单参数写进**已有的图**（用户自己导出的那种）；
 *   · `readDesign()`     反过来从一张图里读出参数，让表单能"接着改"；
 *   · `validateDesign()` 提交前本地校验（规格 3.2 规则二）。
 *
 * 两条硬规矩（都来自规格书，不是我自己发明的）：
 *
 *   **规则一：不按节点 id 定位。**
 *   ComfyUI 前端重新保存一次工作流，节点 id 就会变。所以参数注入只认
 *   `class_type` + `_meta.title` 上的角色标记（如 `[P]positive`），
 *   退一步才按 class_type 认 —— 但 CLIPTextEncode 有两个，正负必须靠连线
 *   从 sampler 走回来，绝不"按顺序猜第一个是正向"。
 *
 *   **规则二：非法工作流不提交。**
 *   尺寸不是 8 的倍数、步数离谱、采样器不在白名单，这些在本地就拦下来，
 *   错误才有得归类（规格第 7 节）。内核报错信息又长又难懂，能拦在前面就别放过去。
 *
 * 本文件不碰 fs / electron / 网络，单元自检能直接调。
 */

// ---------------------------------------------------------------------------
// 角色标记：唯一稳定的定位依据
// ---------------------------------------------------------------------------

/** 角色标记前缀。写在 `_meta.title` 开头，如 `[P]positive` */
export const ROLE_PREFIX = '[P]'

/** 一张文生图图里承担的七个角色 */
export type WorkflowRole = 'checkpoint' | 'positive' | 'negative' | 'latent' | 'sampler' | 'decode' | 'save'

/** 每个角色的标记名（`[P]` 后面那截）、默认 class_type、给人看的名字 */
export const WORKFLOW_ROLES: Record<
  WorkflowRole,
  { tag: string; classType: string; label: string }
> = {
  checkpoint: { tag: 'checkpoint', classType: 'CheckpointLoaderSimple', label: '模型加载' },
  positive: { tag: 'positive', classType: 'CLIPTextEncode', label: '正向提示词' },
  negative: { tag: 'negative', classType: 'CLIPTextEncode', label: '负向提示词' },
  latent: { tag: 'latent', classType: 'EmptyLatentImage', label: '画布尺寸' },
  sampler: { tag: 'sampler', classType: 'KSampler', label: '采样' },
  decode: { tag: 'decode', classType: 'VAEDecode', label: '解码' },
  save: { tag: 'save', classType: 'SaveImage', label: '保存' }
}

/** tag → role 的反查表 */
const TAG_TO_ROLE: Record<string, WorkflowRole> = Object.fromEntries(
  (Object.keys(WORKFLOW_ROLES) as WorkflowRole[]).map((role) => [WORKFLOW_ROLES[role].tag, role])
) as Record<string, WorkflowRole>

// ---------------------------------------------------------------------------
// 白名单（规格 4：采样器 / 调度器"白名单制，不开放全部"）
// ---------------------------------------------------------------------------

/**
 * 允许的采样器。只收 ComfyUI 长期稳定存在的这些 ——
 * 名单外的值提交上去内核会直接报 "Value not in list"，错误信息还看不出是哪个字段。
 */
export const SAMPLER_WHITELIST = [
  'euler',
  'euler_ancestral',
  'heun',
  'dpm_2',
  'dpm_2_ancestral',
  'lms',
  'dpmpp_2m',
  'dpmpp_sde',
  'dpmpp_2m_sde',
  'dpmpp_3m_sde',
  'ddpm',
  'uni_pc'
] as const

/** 允许的调度器 */
export const SCHEDULER_WHITELIST = [
  'normal',
  'karras',
  'exponential',
  'sgm_uniform',
  'simple',
  'ddim_uniform',
  'beta'
] as const

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------

/** 尺寸预设（规格 4：给"方形 / 竖版 / 横版"三选一，不暴露裸数字） */
export type SizePreset = 'square' | 'portrait' | 'landscape' | 'custom'

/** 一档尺寸建议 */
export interface SizeChoice {
  preset: Exclude<SizePreset, 'custom'>
  label: string
  width: number
  height: number
}

/**
 * 按显存档位给三档建议尺寸。
 * 依据：低显存优先跑得动（规格第 1 节"宁可画质平庸，不可跑不动"），
 * 高显存才给 1024 级别。数值都是 8 的倍数。
 */
const SIZE_CHOICES: Record<'low' | 'mid' | 'high', SizeChoice[]> = {
  low: [
    { preset: 'square', label: '方形', width: 512, height: 512 },
    { preset: 'portrait', label: '竖版', width: 512, height: 640 },
    { preset: 'landscape', label: '横版', width: 640, height: 512 }
  ],
  mid: [
    { preset: 'square', label: '方形', width: 640, height: 640 },
    { preset: 'portrait', label: '竖版', width: 512, height: 768 },
    { preset: 'landscape', label: '横版', width: 768, height: 512 }
  ],
  high: [
    { preset: 'square', label: '方形', width: 1024, height: 1024 },
    { preset: 'portrait', label: '竖版', width: 832, height: 1216 },
    { preset: 'landscape', label: '横版', width: 1216, height: 832 }
  ]
}

/** 显存档位 → 该怎么给建议（none 和 low 同一套：都是"先跑得动"） */
export function sizeChoicesFor(tier: 'none' | 'low' | 'mid' | 'high'): SizeChoice[] {
  if (tier === 'high') return SIZE_CHOICES.high
  if (tier === 'mid') return SIZE_CHOICES.mid
  return SIZE_CHOICES.low
}

/** 一套完整的设计参数（就是规格 4 那张表的镜像） */
export interface WorkflowDesignParams {
  /** 模型文件名（必须和 ComfyUI 里 `models/checkpoints` 下的一模一样） */
  checkpoint: string
  positive: string
  negative: string
  /** 选中的预设；改过宽高就自动变 custom */
  preset: SizePreset
  width: number
  height: number
  batch: number
  steps: number
  cfg: number
  sampler: string
  scheduler: string
  seed: number
  /** false = 每次提交前重新摇一个种子（固定种子用于复现，规格 8-4） */
  seedFixed: boolean
}

/**
 * 默认参数。
 * 步数和 CFG 取规格 4 允许范围内的保守值 —— 规格把"具体默认值"列为待定稿（依赖真机实测），
 * 所以这里只给一个能跑通的中庸值，界面允许改，不当成"推荐配置"宣传。
 */
export function defaultDesign(): WorkflowDesignParams {
  return {
    checkpoint: '',
    positive: '',
    negative: '',
    preset: 'square',
    width: 640,
    height: 640,
    batch: 1,
    steps: 20,
    cfg: 7,
    sampler: 'euler',
    scheduler: 'normal',
    seed: 0,
    seedFixed: false
  }
}

/** 摇一个种子（ComfyUI 的 seed 是 64 位无符号范围内的整数） */
export function randomSeed(): number {
  return Math.floor(Math.random() * 0xffffffffffff)
}

/** 按预设取值；custom 就用参数里存的宽高 */
export function resolveSize(
  params: Pick<WorkflowDesignParams, 'preset' | 'width' | 'height'>,
  tier: 'none' | 'low' | 'mid' | 'high' = 'mid'
): { width: number; height: number } {
  if (params.preset === 'custom') return { width: params.width, height: params.height }
  const found = sizeChoicesFor(tier).find((item) => item.preset === params.preset)
  if (!found) return { width: params.width, height: params.height }
  return { width: found.width, height: found.height }
}

// ---------------------------------------------------------------------------
// 校验（规格 3.2 规则二 + 第 4 节的区间）
// ---------------------------------------------------------------------------

/**
 * 校验结论分两级：
 *   · `errors`    —— 提交上去必然失败，**拦住**；
 *   · `warnings`  —— 能跑，但大概率不出好图，**照实说但放行**。
 *
 * 分两级是有意的：一刀切会变成"什么都不能改"，而全放行等于把内核的报错原样
 * 甩给用户。这正是规格 7 要求的"失败要能归类"。
 */
export interface DesignCheck {
  ok: boolean
  errors: string[]
  warnings: string[]
}

/** 尺寸必须是 8 的倍数：VAE 下采样是 8 倍，否则内核会静默裁掉几个像素，图和设定对不上 */
function isMultipleOf8(value: number): boolean {
  return Number.isInteger(value) && value % 8 === 0
}

export function validateDesign(params: WorkflowDesignParams): DesignCheck {
  const errors: string[] = []
  const warnings: string[] = []

  if (params.checkpoint.trim() === '') {
    errors.push('还没选模型文件。ComfyUI 的 models/checkpoints 下必须有这个文件，名字要一模一样。')
  }

  // 尺寸
  const { width, height } = params
  if (!isMultipleOf8(width) || !isMultipleOf8(height)) {
    errors.push(`宽高必须是 8 的倍数（现在 ${width}×${height}）。差几个像素内核会自己裁掉，画面会跟你设的不一致。`)
  }
  if (width < 64 || height < 64) {
    errors.push('宽高最小 64。')
  }
  if (width > 2048 || height > 2048) {
    errors.push('宽高最大 2048。再大基本一定爆显存，不是"慢一点"的问题。')
  }
  if (width * height > 1280 * 1280) {
    warnings.push(`${width}×${height} 的像素量已经超过 1280×1280，8 GB 以下的显存大概率爆。`)
  }

  // 张数
  if (!Number.isInteger(params.batch) || params.batch < 1 || params.batch > 4) {
    errors.push('张数只能是 1 到 4 的整数。再多显存撑不住，一张一张来更稳。')
  } else if (params.batch > 1) {
    warnings.push(`一次出 ${params.batch} 张，显存占用会成倍上升。`)
  }

  // 步数
  if (!Number.isInteger(params.steps) || params.steps < 1 || params.steps > 150) {
    errors.push('步数只能是 1 到 150 的整数。')
  } else if (params.steps < 8 || params.steps > 40) {
    warnings.push(`步数 ${params.steps} 在常规区间（8–40）之外：太低出糊图，太高只是变慢。`)
  }

  // 引导强度
  if (!Number.isFinite(params.cfg) || params.cfg < 0.5 || params.cfg > 30) {
    errors.push('引导强度（CFG）要在 0.5 到 30 之间。')
  } else if (params.cfg < 3 || params.cfg > 12) {
    warnings.push(`CFG ${params.cfg} 偏了：低于 3 会不听话，高于 12 容易焦、颜色发死。常规 4–8。`)
  }

  // 采样器 / 调度器
  if (!(SAMPLER_WHITELIST as readonly string[]).includes(params.sampler)) {
    errors.push(`采样器「${params.sampler}」不在白名单里。可用的：${SAMPLER_WHITELIST.join('、')}`)
  }
  if (!(SCHEDULER_WHITELIST as readonly string[]).includes(params.scheduler)) {
    errors.push(`调度器「${params.scheduler}」不在白名单里。可用的：${SCHEDULER_WHITELIST.join('、')}`)
  }

  // 种子
  if (!Number.isInteger(params.seed) || params.seed < 0) {
    errors.push('种子必须是非负整数。')
  }

  // 提示词长度：CLIP 的 77 token 上限换算不成字符数，所以只给提醒不拦
  if (params.positive.length > 1200) {
    warnings.push(`正向提示词 ${params.positive.length} 字，很可能超过 CLIP 的 77 token 上限，后半段会被忽略。`)
  }

  return { ok: errors.length === 0, errors, warnings }
}

// ---------------------------------------------------------------------------
// 图的形状
// ---------------------------------------------------------------------------

interface GraphNode {
  class_type?: unknown
  inputs?: Record<string, unknown>
  _meta?: { title?: unknown }
}

function isNode(value: unknown): value is GraphNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function classTypeOf(node: unknown): string {
  return isNode(node) && typeof node.class_type === 'string' ? node.class_type : ''
}

function titleOf(node: unknown): string {
  if (!isNode(node) || !isNode(node._meta)) return ''
  return typeof node._meta.title === 'string' ? node._meta.title : ''
}

/** title 形如 `[P]positive` → 'positive'；不是标记格式就返回 null */
function roleFromTitle(node: unknown): WorkflowRole | null {
  const title = titleOf(node)
  if (!title.startsWith(ROLE_PREFIX)) return null
  const tag = title.slice(ROLE_PREFIX.length).trim()
  return TAG_TO_ROLE[tag] ?? null
}

/** 连线格式 `[nodeId, outputIndex]` → 目标节点 id */
function linkTarget(value: unknown): string | null {
  if (!Array.isArray(value) || value.length < 1) return null
  const id = value[0]
  if (typeof id === 'string') return id
  if (typeof id === 'number' && Number.isFinite(id)) return String(id)
  return null
}

function looksLikeSampler(node: unknown): boolean {
  return /sampler/i.test(classTypeOf(node))
}

function looksLikeTextEncoder(node: unknown): boolean {
  return /^CLIPTextEncode/i.test(classTypeOf(node))
}

/**
 * 按角色定位节点。
 *
 * 三步，优先级从高到低（规矩一）：
 *   1. `_meta.title` 上有 `[P]<tag>` 标记 —— 唯一可靠的依据；
 *   2. 只有唯一一个同类节点时，按 class_type 认（CheckpointLoaderSimple 就一个）；
 *   3. CLIPTextEncode 有两个，**只能**从 sampler 的 positive / negative 连线走回来。
 *
 * 第 3 步找不到就返回 null，不做任何猜测 —— 猜错的代价是把负向词写进正向，图直接废掉。
 */
export function locateRoles(graph: Record<string, unknown>): Partial<Record<WorkflowRole, string>> {
  const ids = Object.keys(graph).filter((id) => isNode(graph[id]))
  const found: Partial<Record<WorkflowRole, string>> = {}

  // 第一步：标记
  for (const id of ids) {
    const role = roleFromTitle(graph[id])
    if (role && found[role] === undefined) found[role] = id
  }

  const byClass = (classType: string): string[] =>
    ids.filter((id) => classTypeOf(graph[id]) === classType)

  // 第二步：唯一同类节点
  const singletons: Array<[WorkflowRole, string]> = [
    ['checkpoint', 'CheckpointLoaderSimple'],
    ['latent', 'EmptyLatentImage'],
    ['decode', 'VAEDecode'],
    ['save', 'SaveImage']
  ]
  for (const [role, classType] of singletons) {
    if (found[role] !== undefined) continue
    const matches = byClass(classType)
    if (matches.length === 1) found[role] = matches[0]
  }
  if (found.sampler === undefined) {
    const samplers = ids.filter((id) => looksLikeSampler(graph[id]))
    if (samplers.length === 1) found.sampler = samplers[0]
  }

  // 第三步：正负文本节点只能靠连线
  const samplerIds = found.sampler !== undefined ? [found.sampler] : ids.filter((id) => looksLikeSampler(graph[id]))
  for (const samplerId of samplerIds) {
    const node = graph[samplerId] as GraphNode
    const inputs = node.inputs ?? {}
    if (found.positive === undefined) {
      const pos = linkTarget(inputs.positive)
      if (pos !== null && looksLikeTextEncoder(graph[pos])) found.positive = pos
    }
    if (found.negative === undefined) {
      const neg = linkTarget(inputs.negative)
      if (neg !== null && looksLikeTextEncoder(graph[neg])) found.negative = neg
    }
    if (found.positive !== undefined && found.negative !== undefined) break
  }

  return found
}

// ---------------------------------------------------------------------------
// 从零生成一份图（规格 3.1 的最小可用链路）
// ---------------------------------------------------------------------------

/** 生成图时用的节点 id（只有生成时用；读取和改写一律按角色定位，不看 id） */
const BUILD_IDS = {
  checkpoint: '1',
  positive: '2',
  negative: '3',
  latent: '4',
  sampler: '5',
  decode: '6',
  save: '7'
} as const

/** 输出文件名前缀（主题化前缀随全局文案表定稿，这里先给一个中性名） */
export const OUTPUT_PREFIX = 'MyAve'

/**
 * 从零生成最小文生图工作流。
 *
 * 七个节点、七条连线，就是规格 3.1 那张表。**每个节点都带 `[P]<tag>` 标记**，
 * 所以这份图哪怕被用户拿去 ComfyUI 里重新保存一遍、id 全变了，
 * 回来还能被 `applyDesign()` 认出来。
 */
export function buildWorkflow(params: WorkflowDesignParams): Record<string, unknown> {
  const text = (role: WorkflowRole) => `${ROLE_PREFIX}${WORKFLOW_ROLES[role].tag}`

  return {
    [BUILD_IDS.checkpoint]: {
      class_type: WORKFLOW_ROLES.checkpoint.classType,
      inputs: { ckpt_name: params.checkpoint },
      _meta: { title: text('checkpoint') }
    },
    [BUILD_IDS.positive]: {
      class_type: WORKFLOW_ROLES.positive.classType,
      inputs: { text: params.positive, clip: [BUILD_IDS.checkpoint, 1] },
      _meta: { title: text('positive') }
    },
    [BUILD_IDS.negative]: {
      class_type: WORKFLOW_ROLES.negative.classType,
      inputs: { text: params.negative, clip: [BUILD_IDS.checkpoint, 1] },
      _meta: { title: text('negative') }
    },
    [BUILD_IDS.latent]: {
      class_type: WORKFLOW_ROLES.latent.classType,
      inputs: { width: params.width, height: params.height, batch_size: params.batch },
      _meta: { title: text('latent') }
    },
    [BUILD_IDS.sampler]: {
      class_type: WORKFLOW_ROLES.sampler.classType,
      inputs: {
        seed: params.seed,
        steps: params.steps,
        cfg: params.cfg,
        sampler_name: params.sampler,
        scheduler: params.scheduler,
        denoise: 1,
        model: [BUILD_IDS.checkpoint, 0],
        positive: [BUILD_IDS.positive, 0],
        negative: [BUILD_IDS.negative, 0],
        latent_image: [BUILD_IDS.latent, 0]
      },
      _meta: { title: text('sampler') }
    },
    [BUILD_IDS.decode]: {
      class_type: WORKFLOW_ROLES.decode.classType,
      inputs: { samples: [BUILD_IDS.sampler, 0], vae: [BUILD_IDS.checkpoint, 2] },
      _meta: { title: text('decode') }
    },
    [BUILD_IDS.save]: {
      class_type: WORKFLOW_ROLES.save.classType,
      inputs: { filename_prefix: OUTPUT_PREFIX, images: [BUILD_IDS.decode, 0] },
      _meta: { title: text('save') }
    }
  }
}

// ---------------------------------------------------------------------------
// 把参数写进已有的图
// ---------------------------------------------------------------------------

/** 每个角色实际写了哪些字段（界面用来说"改了哪几项"） */
export type DesignApplied = Record<WorkflowRole, boolean>

export interface DesignPatchResult {
  ok: boolean
  graph: Record<string, unknown>
  applied: DesignApplied
  /** 没写进去的原因（按角色给，不是一句话概括） */
  missing: Partial<Record<WorkflowRole, string>>
}

/**
 * 把设计参数写进一张已有的图。**只改表单覆盖的字段**，其余一律不动 ——
 * 这份图可能是用户精心调的 LoRA 链、ControlNet、放大工序，碰一个字段就可能毁掉。
 *
 * 提示词也在这里写：工坊的产出最终就是 `positive` / `negative` 两个字段，
 * 跟设计器共用同一次注入，不必分两步。
 *
 * 返回的是**新图**（深拷贝），入参不被修改。
 */
export function applyDesign(graph: Record<string, unknown>, params: WorkflowDesignParams): DesignPatchResult {
  const emptyApplied: DesignApplied = {
    checkpoint: false,
    positive: false,
    negative: false,
    latent: false,
    sampler: false,
    decode: false,
    save: false
  }

  let next: Record<string, unknown>
  try {
    next = JSON.parse(JSON.stringify(graph)) as Record<string, unknown>
  } catch {
    return {
      ok: false,
      graph,
      applied: emptyApplied,
      missing: { checkpoint: '这份工作流没法深拷贝（可能含循环引用）' }
    }
  }

  const roles = locateRoles(next)
  const applied: DesignApplied = { ...emptyApplied }
  const missing: Partial<Record<WorkflowRole, string>> = {}

  const write = (role: WorkflowRole, fields: Record<string, unknown>): void => {
    const id = roles[role]
    if (id === undefined) {
      missing[role] = `没找到「${WORKFLOW_ROLES[role].label}」节点（${WORKFLOW_ROLES[role].classType}）`
      return
    }
    const node = next[id]
    if (!isNode(node)) {
      missing[role] = `节点 ${id} 结构不对`
      return
    }
    const inputs = node.inputs ?? {}
    Object.assign(inputs, fields)
    node.inputs = inputs
    applied[role] = true
  }

  write('checkpoint', { ckpt_name: params.checkpoint })
  write('positive', { text: params.positive })
  write('negative', { text: params.negative })
  write('latent', { width: params.width, height: params.height, batch_size: params.batch })
  write('sampler', {
    seed: params.seed,
    steps: params.steps,
    cfg: params.cfg,
    sampler_name: params.sampler,
    scheduler: params.scheduler
  })

  /*
   * 模型、正负、画布、采样这五项是必改的；解码和保存不改也要算"这张图具备"，
   * 否则界面会把一个完全正常的工作流报成"缺两处"。
   */
  if (roles.decode !== undefined) applied.decode = true
  if (roles.save !== undefined) applied.save = true

  const required: WorkflowRole[] = ['checkpoint', 'positive', 'negative', 'latent', 'sampler']
  const ok = required.every((role) => applied[role])

  return { ok, graph: next, applied, missing }
}

// ---------------------------------------------------------------------------
// 从已有的图反读参数（让表单能"接着改"）
// ---------------------------------------------------------------------------

/**
 * 从一张图里读出认得的参数。
 * 读不出来的字段**留空**（不填默认值），界面据此提示"这项没读到，你自己定"。
 */
export function readDesign(graph: Record<string, unknown>): Partial<WorkflowDesignParams> {
  const roles = locateRoles(graph)
  const result: Partial<WorkflowDesignParams> = {}

  const inputsOf = (role: WorkflowRole): Record<string, unknown> | null => {
    const id = roles[role]
    if (id === undefined) return null
    const node = graph[id]
    return isNode(node) && isNode(node.inputs) ? node.inputs : null
  }

  const checkpoint = inputsOf('checkpoint')
  if (checkpoint && typeof checkpoint.ckpt_name === 'string') result.checkpoint = checkpoint.ckpt_name

  const positive = inputsOf('positive')
  if (positive && typeof positive.text === 'string') result.positive = positive.text

  const negative = inputsOf('negative')
  if (negative && typeof negative.text === 'string') result.negative = negative.text

  const latent = inputsOf('latent')
  if (latent) {
    if (typeof latent.width === 'number') result.width = latent.width
    if (typeof latent.height === 'number') result.height = latent.height
    if (typeof latent.batch_size === 'number') result.batch = latent.batch_size
    // 读到宽高就对一下预设，对上才认为是预设值
    if (typeof latent.width === 'number' && typeof latent.height === 'number') {
      result.preset = matchPreset(latent.width, latent.height)
    }
  }

  const sampler = inputsOf('sampler')
  if (sampler) {
    if (typeof sampler.seed === 'number') {
      result.seed = sampler.seed
      result.seedFixed = true
    }
    if (typeof sampler.steps === 'number') result.steps = sampler.steps
    if (typeof sampler.cfg === 'number') result.cfg = sampler.cfg
    if (typeof sampler.sampler_name === 'string') result.sampler = sampler.sampler_name
    if (typeof sampler.scheduler === 'string') result.scheduler = sampler.scheduler
  }

  return result
}

/** 宽高能不能对上某个预设（三档都试） */
function matchPreset(width: number, height: number): SizePreset {
  for (const tier of ['low', 'mid', 'high'] as const) {
    for (const choice of SIZE_CHOICES[tier]) {
      if (choice.width === width && choice.height === height) return choice.preset
    }
  }
  return 'custom'
}

/** 一份图的角色覆盖情况（界面上"这份图认得出几个环节"那一行） */
export function describeCoverage(graph: Record<string, unknown>): { found: number; total: number; labels: string[] } {
  const roles = locateRoles(graph)
  const all = Object.keys(WORKFLOW_ROLES) as WorkflowRole[]
  const labels = all.filter((role) => roles[role] !== undefined).map((role) => WORKFLOW_ROLES[role].label)
  return { found: labels.length, total: all.length, labels }
}

// ---------------------------------------------------------------------------
// 把渲染层递过来的参数收干净（过 IPC 的边界）
// ---------------------------------------------------------------------------

/**
 * 校验并归一化设计参数。
 *
 * 渲染层不是可信边界：`design` 是一坨 `unknown`，字段可能是字符串、可能是 `undefined`、
 * 也可能被改成负数。这里逐字段查类型，**查不过就报错，不静默补默认值** ——
 * 静默补值会让"我以为设了 40 步、其实跑的是 20 步"这种事故查不出来。
 */
export function parseDesignInput(
  raw: unknown
): { ok: true; params: WorkflowDesignParams } | { ok: false; error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: '设计参数不是对象' }
  }
  const input = raw as Record<string, unknown>

  const str = (key: string, fallback = ''): string => (typeof input[key] === 'string' ? (input[key] as string) : fallback)
  const num = (key: string): number | null => (typeof input[key] === 'number' && Number.isFinite(input[key] as number) ? (input[key] as number) : null)

  const checkpoint = str('checkpoint')
  const positive = str('positive')
  const negative = str('negative')
  const width = num('width')
  const height = num('height')
  const batch = num('batch')
  const steps = num('steps')
  const cfg = num('cfg')
  const seed = num('seed')

  if (width === null || height === null) return { ok: false, error: '宽高必须是数字' }
  if (batch === null) return { ok: false, error: '张数必须是数字' }
  if (steps === null) return { ok: false, error: '步数必须是数字' }
  if (cfg === null) return { ok: false, error: '引导强度必须是数字' }
  if (seed === null) return { ok: false, error: '种子必须是数字' }

  const presetRaw = str('preset', 'custom')
  const preset: SizePreset =
    presetRaw === 'square' || presetRaw === 'portrait' || presetRaw === 'landscape' || presetRaw === 'custom'
      ? presetRaw
      : 'custom'

  return {
    ok: true,
    params: {
      checkpoint,
      positive,
      negative,
      preset,
      width,
      height,
      batch,
      steps,
      cfg,
      sampler: str('sampler', 'euler'),
      scheduler: str('scheduler', 'normal'),
      seed,
      seedFixed: input.seedFixed === true
    }
  }
}
