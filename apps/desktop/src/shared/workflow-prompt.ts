/**
 * 把提示词写进 ComfyUI 的 API 格式工作流（P5-T04 的最后一厘米）
 *
 * 背景：出图任务提交的是**用户自己在 ComfyUI 里导出的 API 格式 JSON**，
 * 提示词本来就写死在里面的 `CLIPTextEncode.inputs.text` 上。提示词工坊拼出来的
 * 那一串如果只是"复制到剪贴板让你自己去粘"，这条路就断在最后一步了。
 *
 * 这里做的事：顺着 KSampler 的 `positive` / `negative` 连线找到真正的文本节点，
 * 把 text 换掉。**只换 text，不碰别的字段** —— 权重、种子、模型、分辨率一律不动。
 *
 * 三条规矩：
 *   1. **不改入参**：先深拷贝再改。传入的 graph 是主进程里的待提交缓存，
 *      万一这次提交失败要还回去重试，被就地改过就会污染下一次。
 *   2. **不猜结构**：找不到 sampler 连线、或者连线指向的不是文本节点，就明确报错，
 *      不"按节点顺序猜一个"。猜错的后果是把负向提示词写进正向，图直接毁掉。
 *   3. **允许只改一边**：只给 positive 就只改正向；负向找不到节点不算失败，
 *      在 changed 里如实标 false，界面据此说"负向没找到节点，没动"。
 *
 * 本文件不碰 fs / electron，单元自检能直接调。
 */

export interface PromptPatch {
  positive?: string
  negative?: string
}

export interface PromptPatchApplied {
  /** 换过 text 之后的新图（入参没被改） */
  graph: Record<string, unknown>
  /** 哪一边真的写进去了 */
  changed: { positive: boolean; negative: boolean }
  /** 写进了哪个节点（节点 id；没找到就是 null） */
  targets: { positive: string | null; negative: string | null }
}

export type PromptPatchResult = ({ ok: true } & PromptPatchApplied) | { ok: false; error: string }

interface GraphNode {
  class_type?: unknown
  inputs?: Record<string, unknown>
}

function isNode(value: unknown): value is GraphNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function classType(node: unknown): string {
  return isNode(node) && typeof node.class_type === 'string' ? node.class_type : ''
}

/** 是不是一个采样器节点（KSampler / KSamplerAdvanced / SamplerCustom / *Sampler*） */
function looksLikeSampler(node: unknown): boolean {
  return /sampler/i.test(classType(node))
}

/** 是不是一个文本编码节点（CLIPTextEncode / CLIPTextEncodeSDXL / CLIPTextEncodeFlux …） */
function looksLikeTextEncoder(node: unknown): boolean {
  return /^CLIPTextEncode/i.test(classType(node))
}

/** 从 link 里取目标节点 id；ComfyUI 的连线格式是 `[nodeId, outputIndex]` */
function linkTarget(value: unknown): string | null {
  if (!Array.isArray(value) || value.length < 1) return null
  const id = value[0]
  if (typeof id === 'string') return id
  if (typeof id === 'number' && Number.isFinite(id)) return String(id)
  return null
}

/** 把 text 写到某个节点的 inputs 上（节点不存在或不是文本节点 → 返回 null） */
function writeText(graph: Record<string, unknown>, nodeId: string | null, text: string): string | null {
  if (!nodeId) return null
  const node = graph[nodeId]
  if (!isNode(node) || !looksLikeTextEncoder(node)) return null
  const inputs = node.inputs
  if (!inputs || typeof inputs !== 'object') return null
  inputs.text = text
  return nodeId
}

/**
 * 应用提示词补丁。
 *
 * 优先走 sampler 的 positive / negative 连线（这是 ComfyUI 自己的语义，最可靠）；
 * 一个 sampler 都找不到时，只在**全图恰好只有一个文本节点**且用户只改正向的情况下
 * 落到那个节点上 —— 这种工作流（单文本节点 + 直接采样）确实存在，猜也猜得准。
 * 其余情况一律报错。
 */
export function applyPromptPatch(graph: Record<string, unknown>, patch: PromptPatch): PromptPatchResult {
  const wantsPositive = typeof patch.positive === 'string' && patch.positive.trim() !== ''
  const wantsNegative = typeof patch.negative === 'string' && patch.negative.trim() !== ''
  if (!wantsPositive && !wantsNegative) {
    return { ok: false, error: '没有要写入的提示词（正向和负向都是空的）' }
  }

  // 深拷贝：入参是待提交缓存，不能就地改
  let next: Record<string, unknown>
  try {
    next = JSON.parse(JSON.stringify(graph)) as Record<string, unknown>
  } catch {
    return { ok: false, error: '这份工作流没法复制（可能含循环引用），不能注入提示词' }
  }

  const ids = Object.keys(next).filter((id) => isNode(next[id]))
  const samplers = ids.filter((id) => looksLikeSampler(next[id]))
  const textNodes = ids.filter((id) => looksLikeTextEncoder(next[id]))

  let positiveId: string | null = null
  let negativeId: string | null = null
  let samplerId: string | null = null

  for (const id of samplers) {
    const node = next[id] as GraphNode
    const inputs = node.inputs ?? {}
    const pos = linkTarget(inputs.positive)
    const neg = linkTarget(inputs.negative)
    // 一边都没接上就换下一个 sampler（有些工作流会把两个采样器串起来）
    if (positiveId === null && pos !== null) {
      positiveId = pos
      samplerId = id
    }
    if (negativeId === null && neg !== null) negativeId = neg
    if (positiveId !== null && negativeId !== null) break
  }

  // 退化路径：没有任何 sampler 连线，但全图只有一个文本节点
  if (positiveId === null && negativeId === null && textNodes.length === 1 && !wantsNegative) {
    positiveId = textNodes[0]
  }

  const changed = { positive: false, negative: false }
  const targets = { positive: null as string | null, negative: null as string | null }

  if (wantsPositive) {
    const written = writeText(next, positiveId, patch.positive as string)
    if (written !== null) {
      changed.positive = true
      targets.positive = written
    }
  }

  if (wantsNegative) {
    const written = writeText(next, negativeId, patch.negative as string)
    if (written !== null) {
      changed.negative = true
      targets.negative = written
    }
  }

  if (!changed.positive && !changed.negative) {
    if (textNodes.length === 0) {
      return {
        ok: false,
        error: '这份工作流里没有文本编码节点（CLIPTextEncode），没法写入提示词。请确认导出的是 API 格式'
      }
    }
    return {
      ok: false,
      error: `找到了 ${textNodes.length} 个文本节点，但没能确定哪个是正向/负向（采样器没接 positive / negative 连线）。这份工作流建议直接在 ComfyUI 里改提示词。`
    }
  }

  if (samplerId !== null && !changed.negative && wantsNegative) {
    // 这里不算失败：正向已经写进去了，负向的连线可能压根没接（有些工作流真的不用负向）
    return { ok: true, graph: next, changed, targets }
  }

  return { ok: true, graph: next, changed, targets }
}
