/**
 * AI 工作台的契约（P5-T01 检测 / P5-T02 引导安装）
 *
 * 工作台是"把人接到本机 ComfyUI 上"的入口，不是把 ComfyUI 打包进来。
 * 所以这一层只有三样东西：
 *   1. 四种状态的**界面文案**（未安装 / 未启动 / 就绪 / 异常）—— 每种都必须有话说，不许白屏；
 *   2. 官方下载地址（只认官方，不带任何第三方镜像 / 捆绑包）；
 *   3. 探测默认地址 127.0.0.1:8188。
 *
 * 本文件不碰网络、不碰 fs、不碰 electron，单元自检能直接调。
 */

/** 与网关 `ComfyUiState` 同一套值（那边是探测实现，这边是界面契约） */
export type WorkbenchState = 'ready' | 'not-running' | 'not-installed' | 'error'

/** 默认探测地址（ComfyUI 桌面版的默认端口） */
export const COMFYUI_DEFAULT_ENDPOINT = 'http://127.0.0.1:8188'

/** 官方下载页（只给这一个；任务书禁止第三方镜像与捆绑包） */
export const COMFYUI_OFFICIAL_DOWNLOAD = 'https://www.comfy.org/download'

/** 允许从应用内打开的地址白名单（多一个都不行） */
export const ALLOWED_EXTERNAL_URLS = [COMFYUI_OFFICIAL_DOWNLOAD] as const

/** 一次探测的结论（过 IPC 的扁平形状） */
export interface WorkbenchProbe {
  state: WorkbenchState
  /** 给人看的一句话（主进程写好，界面直接用） */
  detail: string
  /** 探测耗时（毫秒） */
  latencyMs: number
  /** 就绪时的版本号 */
  version: string | null
  /** 就绪时的设备数（显卡 / CPU） */
  devices: number | null
  /** 探测地址（便于主人核对） */
  endpoint: string
  /** 本机是否装了 ComfyUI（装了但没启动 → state=not-running） */
  installed: boolean
  /** 本机安装路径（找到了才有） */
  installPath: string | null
}

/** 每种状态的标题与"下一步该干什么"（界面直接照着渲染） */
export const WORKBENCH_STATE_TEXT: Record<
  WorkbenchState,
  { title: string; hint: string; canStartTask: boolean }
> = {
  ready: {
    title: 'ComfyUI 已就绪',
    hint: '可以提交出图任务了。',
    canStartTask: true
  },
  'not-running': {
    title: 'ComfyUI 装了，但没启动',
    hint: '先打开 ComfyUI 桌面版（或启动它的服务），然后点「重新检测」。',
    canStartTask: false
  },
  'not-installed': {
    title: '这台机器上还没装 ComfyUI',
    hint: '装官方桌面版之后回到这里点「重新检测」；软件不会替你安装，也不会静默下载。',
    canStartTask: false
  },
  error: {
    title: '检测出错了',
    hint: '多半是地址被占用或服务返回异常。看一眼下面的详情，再点「重新检测」。',
    canStartTask: false
  }
}

/** 状态 → 给界面的一句"人话"（含本机安装信息，不额外拼文案） */
export function describeWorkbenchProbe(probe: WorkbenchProbe): string {
  const text = WORKBENCH_STATE_TEXT[probe.state]
  const where = probe.installPath ? `（本机安装：${probe.installPath}）` : ''
  return `${text.title}。${probe.detail}${where}`
}

// ---------------------------------------------------------------------------
// 出图任务（P5-T05）：用**你自己导出的工作流**，不自带模型与提示词
// ---------------------------------------------------------------------------

/** 一份导入的工作流（文件名给界面看；图本身只在主进程里） */
export interface WorkflowFileInfo {
  name: string
  /** 节点数（给界面显示"这不是一个空文件"） */
  nodeCount: number
  /**
   * 从这份图里读回来的设计参数（读不出就是空对象）。
   * 用途：用户选了自己导出的工作流之后，设计表单能"接着改"，而不是从空白开始。
   * 只有读得出的字段才在，不填默认值 —— 没读到就是没读到。
   */
  design?: Partial<import('./workflow-design').WorkflowDesignParams>
  /** 这份图认得出几个环节（七个角色里覆盖了几个） */
  coverage?: { found: number; total: number; labels: string[] }
}

export type WorkflowPickResult =
  | { ok: true; token: string; info: WorkflowFileInfo }
  | { ok: false; error: string }

/**
 * 校验一份工作流 JSON。
 * 只做"能不能当图提交"的最低限度检查，不判断节点是否合法 —— 那是 ComfyUI 的事。
 */
export function validateWorkflow(text: string): { ok: true; graph: Record<string, unknown>; nodeCount: number } | { ok: false; error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (err: unknown) {
    return { ok: false, error: `不是合法的 JSON：${err instanceof Error ? err.message.slice(0, 120) : '解析失败'}` }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: '工作流应该是一个 JSON 对象（节点 id → 节点定义）' }
  }
  const graph = parsed as Record<string, unknown>
  // ComfyUI 的 API 格式图：键是节点 id，值是带 class_type 的对象
  const nodes = Object.values(graph).filter(
    (value) => typeof value === 'object' && value !== null && typeof (value as Record<string, unknown>).class_type === 'string'
  )
  if (nodes.length === 0) {
    return {
      ok: false,
      error: '这个 JSON 里没有 ComfyUI 节点（节点要带 class_type）。请在 ComfyUI 里用「Save (API Format)」导出，不要用普通保存的工作流界面格式'
    }
  }
  return { ok: true, graph, nodeCount: nodes.length }
}

/** 一次提交的结果 */
export interface WorkbenchSubmitResult {
  promptId: string
  /** 队列里排第几（ComfyUI 会给，没给就是 null） */
  number: number | null
}

/** 一次轮询的结果 */
export interface WorkbenchHistoryResult {
  status: 'pending' | 'completed' | 'error'
  /** 输出文件名（只给名字，不在这里取图） */
  outputs: string[]
  /** 输出文件的完整三件套（取图要用 subfolder / type；P5-T03） */
  images: WorkbenchOutputImage[]
  /** 失败原因（status=error 时才有） */
  errorDetail: string | null
}

/** ComfyUI 侧的一份输出文件（不含服务器绝对路径） */
export interface WorkbenchOutputImage {
  filename: string
  /** 子目录，可能为空串 */
  subfolder: string
  /** output / temp / input */
  type: string
}

/** 已经落到本机、能被 <img> 直接显示的一张图 */
export interface WorkbenchImage {
  /** 自定义协议地址 `myave-output://image/<内容哈希>.<ext>`（地址由主进程解释） */
  url: string
  /** 原始文件名（给界面显示，不参与取文件） */
  name: string
  /** 像素尺寸（解不出来就是 null） */
  width: number | null
  height: number | null
}

/** 取一次出图结果的结论 */
export interface WorkbenchOutputsResult {
  images: WorkbenchImage[]
  /** 取不到 / 不是图片 / 太大 而被跳过的张数（如实报，不静默丢） */
  skipped: number
  /** 给人看的一句补充（有跳过时才写） */
  notice: string | null
}

// ---------------------------------------------------------------------------
// 资源与 GPU 档位（P5-T06）
// ---------------------------------------------------------------------------

/** 一台设备（从 ComfyUI 的 /system_stats 来） */
export interface GpuDevice {
  name: string
  type: string | null
  vramTotalMb: number | null
  vramFreeMb: number | null
}

/**
 * GPU 档位：**粗档**，只用来给一句"你大概能跑多大的图"的提示，不是性能承诺。
 * 按显存总量分：没有显卡 → none；< 4GB → low；4~8GB → mid；> 8GB → high。
 */
export type GpuTier = 'none' | 'low' | 'mid' | 'high'

export const GPU_TIER_TEXT: Record<GpuTier, { label: string; hint: string }> = {
  none: {
    label: '没检测到显卡',
    hint: 'ComfyUI 会退回 CPU 跑，出图会很慢；建议开小分辨率、少步数。'
  },
  low: {
    label: '入门档（显存 < 4 GB）',
    hint: '建议 512×512 上下、步数别拉太高；大图容易爆显存。'
  },
  mid: {
    label: '主流档（显存 4~8 GB）',
    hint: '常规 512~768 分辨率、SD1.5 级别的模型比较稳。'
  },
  high: {
    label: '宽裕档（显存 > 8 GB）',
    hint: '768 以上、更大的模型也能试；仍然受你工作流里的模型影响。'
  }
}

/** 按最大显存算档位；没有设备或全都没有显存数字 → none */
export function gpuTier(devices: GpuDevice[]): GpuTier {
  let maxVram = 0
  for (const device of devices) {
    if (device.vramTotalMb !== null && device.vramTotalMb > maxVram) maxVram = device.vramTotalMb
  }
  if (maxVram === 0) return 'none'
  if (maxVram < 4 * 1024) return 'low'
  if (maxVram <= 8 * 1024) return 'mid'
  return 'high'
}

/** 设备的显示写法：名字 + 显存（拿不到就写"显存未知"） */
export function describeDevice(device: GpuDevice): string {
  const vram =
    device.vramTotalMb === null
      ? '显存未知'
      : `${(device.vramTotalMb / 1024).toFixed(1)} GB 显存` +
        (device.vramFreeMb === null ? '' : `（空闲 ${(device.vramFreeMb / 1024).toFixed(1)} GB）`)
  return `${device.name} · ${vram}`
}

/** GPU 查询结果（过 IPC 用） */
export type GpuProbeResult =
  | { ok: true; devices: GpuDevice[]; tier: GpuTier; detail: string }
  | { ok: false; error: string }

// ---------------------------------------------------------------------------
// 资源目录（P5-T06 剩余）：模型与工作流的本地路径 + 缺件引导
// ---------------------------------------------------------------------------

/** 一个目录的探针结果 */
export interface ResourceDirectory {
  /** 目录绝对路径（可能不存在） */
  path: string
  exists: boolean
  /** 里面有多少个文件（只看一层，不递归；读不到就是 null） */
  fileCount: number | null
}

/** 一次资源探测 */
export interface WorkbenchResources {
  /** ComfyUI 安装目录（找不到就是 null） */
  installPath: string | null
  models: ResourceDirectory | null
  workflows: ResourceDirectory | null
  /** 给人看的两三行说明（含"要自己下载，软件不分发模型"） */
  lines: string[]
}

/**
 * 从安装目录推出资源目录。
 * 只做**最朴素的两种**落点：桌面版 `<安装目录>/models`、用户工作流 `<安装目录>/user/default/workflows`。
 * 推导不出来就返回 null —— 不猜、不去扫整块盘。
 */
export function resourceDirectoryOf(installPath: string | null, kind: 'models' | 'workflows'): string | null {
  if (installPath === null || installPath.trim() === '') return null
  const base = installPath.replace(/[\\/]+$/, '')
  const sep = base.includes('\\') ? '\\' : '/'
  return kind === 'models' ? `${base}${sep}models` : `${base}${sep}user${sep}default${sep}workflows`
}

// ---------------------------------------------------------------------------
// 模型清单（工作流设计要用：得先知道有哪些 checkpoint 可选）
// ---------------------------------------------------------------------------

/** 模型文件的扩展名白名单（只认 ComfyUI 真能加载的这几种） */
export const CHECKPOINT_EXTENSIONS = ['.safetensors', '.sft', '.ckpt', '.pt', '.pth', '.gguf'] as const

/** 一份清单最多给多少条（再多下拉框就没法用了，也不该把几万行喂给界面） */
export const CHECKPOINT_LIST_LIMIT = 300

/**
 * 从 `/object_info/CheckpointLoaderSimple` 的返回里抠出模型名清单。
 *
 * ComfyUI 的形状是：
 * ```
 * { "CheckpointLoaderSimple": { "input": { "required": { "ckpt_name": [ ["a.safetensors", ...], {...} ] } } } }
 * ```
 * 也兼容直接传全量 `/object_info`（外层多一层节点名）。抠不出来返回 null，
 * 交给调用方回退到扫目录 —— **不返回空数组假装"没有模型"**，这两种情况结论不一样。
 */
export function checkpointsFromObjectInfo(root: unknown): string[] | null {
  if (typeof root !== 'object' || root === null || Array.isArray(root)) return null
  const outer = root as Record<string, unknown>

  // 可能是单节点定义，也可能是 `{ CheckpointLoaderSimple: {...} }`
  const node = 'input' in outer ? outer : (outer['CheckpointLoaderSimple'] as Record<string, unknown> | undefined)
  if (typeof node !== 'object' || node === null) return null
  const input = (node as Record<string, unknown>).input
  if (typeof input !== 'object' || input === null) return null
  const required = (input as Record<string, unknown>).required
  if (typeof required !== 'object' || required === null) return null
  const ckpt = (required as Record<string, unknown>).ckpt_name
  if (!Array.isArray(ckpt) || !Array.isArray(ckpt[0])) return null

  const names = ckpt[0].filter((item): item is string => typeof item === 'string' && item.trim() !== '')
  if (names.length === 0) return null
  return dedupeSorted(names).slice(0, CHECKPOINT_LIST_LIMIT)
}

/** 只保留模型类文件、排序、去重、截断（大小写不敏感排序，免得 SDXL 排在 anon 后面） */
export function filterCheckpointFiles(names: string[]): string[] {
  const kept = names.filter((name) => {
    const lower = name.toLowerCase()
    return CHECKPOINT_EXTENSIONS.some((ext) => lower.endsWith(ext))
  })
  return dedupeSorted(kept).slice(0, CHECKPOINT_LIST_LIMIT)
}

function dedupeSorted(names: string[]): string[] {
  const unique = Array.from(new Set(names.map((name) => name.trim()).filter((name) => name !== '')))
  unique.sort((a, b) => a.localeCompare(b, 'zh-CN', { sensitivity: 'base' }))
  return unique
}

/**
 * 一次模型清单查询的结论。
 *
 * `source` 要说清楚清单是哪来的：`kernel` 是内核自己报的（最准，含子目录），
 * `directory` 是扫 `models/checkpoints` 得到的（ComfyUI 没启动时用）。
 * 两者都没有时 `files` 为空且 `note` 会写明原因 —— 界面据此告诉用户"先启动 ComfyUI"。
 */
export interface CheckpointListResult {
  files: string[]
  source: 'kernel' | 'directory' | 'none'
  /** 扫目录时用的路径（内核来源时也为 null） */
  directory: string | null
  /** 给人看的一句补充（为空表示不需要解释） */
  note: string | null
}
