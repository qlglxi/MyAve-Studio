/**
 * AI 接口配置的跨进程契约与校验（P2-T10 / P2-T13）
 *
 * **密钥绝不在这里**：本结构只放"非密钥"的三样东西 —— 接口地址（Base URL）、默认模型、配置名。
 * 密钥走 P1-T06 的加密通道（main/data/secrets.ts 的 SecretStore），
 * 渲染层只能拿到一个布尔：`hasKey[configId]`（"这个配置有没有存过密钥"）。
 *
 * 规矩（和背景图 / 音乐 / 自定义主题一致）：
 *   · 渲染层说不出键名、说不出 SQL、**永远拿不到密钥明文**；
 *   · Base URL 必须过白名单：只认 http / https，不许带用户名密码，不许带查询串与片段，
 *     长度有限 —— 它是会被主进程拿去发请求的地址，不能由渲染层随便塞。
 *
 * 纯逻辑（不 import electron、不碰 SQL），`npm test` 里能直接钉住。
 */

/** 最多存几套配置（PRD 的"多配置"是备用接口，不是配置仓库）。 */
export const MAX_AI_CONFIGS = 8
/** 配置名长度上限 */
export const MAX_AI_CONFIG_NAME = 24
/** Base URL 长度上限 */
export const MAX_BASE_URL_LENGTH = 200
/** 模型名长度上限 */
export const MAX_MODEL_LENGTH = 80

/** 一套 AI 接口配置（**不含密钥**）。 */
export interface AiConfig {
  /** 稳定 id（主进程生成，形如 `c-3f9a1c2b`） */
  id: string
  /** 主人起的名字（"主力"、"备用"这种） */
  name: string
  /** 接口根地址，例如 https://api.example.com/v1（不含 /chat/completions） */
  baseUrl: string
  /** 默认模型名 */
  model: string
  /** 最后一次保存时间（ISO） */
  updatedAt: string
}

/** 渲染层看到的完整状态。 */
export interface AiConfigState {
  /** 已保存的配置（最新的在前） */
  list: AiConfig[]
  /** 当前生效的配置 id；null = 还没配过 */
  activeId: string | null
  /**
   * 每个配置**有没有存过密钥**（布尔）。
   * 为什么用 Record 而不是数组：界面按 id 查，顺序无关；也方便将来加"用环境变量兜底"之类的来源。
   */
  hasKey: Record<string, boolean>
  /** 加密通道本身可不可用（不可用时保存密钥会失败，界面要提前说明） */
  encryptionAvailable: boolean
  /** 要不要给主人看一句解释。null = 没什么要说的 */
  notice: string | null
}

export type AiConfigResult = { ok: true; state: AiConfigState } | { ok: false; error: string }

/** 一键测试的结果（P2-T12）。 */
export interface AiTestResult {
  /** 延迟（毫秒）：从发起到拿到响应 */
  latencyMs: number
  /** 服务端给的模型列表（可能为空数组：有些兼容实现不实现 /models） */
  models: string[]
  /** 是否真的发了一次最小 chat 请求并成功 */
  chatOk: boolean
  /** 给主人看的一句话 */
  message: string
  /** 分类：界面可以据此上色，但文案已经写清楚了 */
  kind: 'ok' | 'auth' | 'unreachable' | 'model' | 'timeout' | 'rate-limit' | 'server' | 'protocol' | 'config'
}

export type AiTestResponse = { ok: true; result: AiTestResult } | { ok: false; error: string }

// ---------------------------------------------------------------------------
// 用量（P2-T14）
// ---------------------------------------------------------------------------

/**
 * 一格用量。与网关内部那个 `UsageSnapshot` 结构一致，但**定义在 shared** ——
 * 渲染层不能 import 主进程代码，而界面要显示这些数字。
 * `estimated` 的含义（红线）：这个格子掺过估算值，界面必须注明口径。
 */
export interface AiUsageTotals {
  /** null = 全部配置合计 */
  configId: string | null
  requests: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  estimated: boolean
  firstAt: number | null
  lastAt: number | null
}

/** 设置页用量区要的全部数字。 */
export interface AiUsageState {
  /** 全部配置合计 */
  overall: AiUsageTotals
  /** 按配置（新的在前） */
  byConfig: Array<{ configId: string; label: string; snapshot: AiUsageTotals }>
  /** 按日（新的在前，默认最近 14 天） */
  daily: Array<{ day: string; snapshot: AiUsageTotals }>
}

/**
 * 用量通道的返回。
 *
 * 为什么不直接返回 `AiUsageState`：用量要读库，库没就绪 / 统计坏了都会失败，
 * 界面必须能显示「读不出来」，而不是显示一堆 0 —— 0 会被读成「真没用过」。
 */
export type AiUsageResult = { ok: true; usage: AiUsageState } | { ok: false; error: string }

// ---------------------------------------------------------------------------
// 校验
// ---------------------------------------------------------------------------

/**
 * 校验 Base URL。只认 http/https，且：
 *   · 不许带用户名密码（`https://user:pass@host`）—— 那是把凭据写进地址，绝不允许；
 *   · 不许带查询串与片段（`?`、`#`）—— 拼接请求路径时会出错；
 *   · 只保留 origin + pathname，末尾斜杠去掉（后面 joinUrl 自己会加）。
 */
export function sanitizeBaseUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text.length === 0 || text.length > MAX_BASE_URL_LENGTH) return null
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username !== '' || url.password !== '') return null
  if (url.search !== '' || url.hash !== '') return null
  const path = url.pathname.replace(/\/+$/, '')
  return `${url.protocol}//${url.host}${path}`
}

/** 校验模型名：可见 ASCII + 常见分隔符（各家命名五花八门，不做过度限制）。 */
export function sanitizeModel(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text.length === 0 || text.length > MAX_MODEL_LENGTH) return null
  if (!/^[A-Za-z0-9._:\-/]+$/.test(text)) return null
  return text
}

/** 校验配置名：去控制字符、限长；空名给一个默认名（不因为它把整个保存卡住）。 */
export function sanitizeConfigName(value: unknown, fallbackIndex = 1): string {
  if (typeof value !== 'string') return `配置 ${fallbackIndex}`
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return cleaned.length === 0 ? `配置 ${fallbackIndex}` : cleaned.slice(0, MAX_AI_CONFIG_NAME)
}

/** id 长得像不像我们自己发的（`c-` + 8 位十六进制）。 */
export function isAiConfigId(value: unknown): value is string {
  return typeof value === 'string' && /^c-[0-9a-f]{8}$/.test(value)
}

/** 生成一个不重复的 id（与自定义主题同一套做法）。 */
export function makeAiConfigId(taken: readonly string[], random: () => number = Math.random): string {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const value = Math.floor(random() * 0xffffffff)
      .toString(16)
      .padStart(8, '0')
      .slice(0, 8)
    const id = `c-${value}`
    if (!taken.includes(id)) return id
  }
  const fallback = `c-${Date.now().toString(16).slice(-8).padStart(8, '0')}`
  return taken.includes(fallback) ? `c-${'f'.repeat(8)}` : fallback
}

/**
 * 密钥的**形状**校验（不做真实性校验 —— 那是服务端的事）。
 * 只用来挡住"明显不是密钥"的输入（空串、超长、含换行/控制字符）。
 */
export function looksLikeSecret(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (text.length < 8 || text.length > 512) return false
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u001f\u007f]/.test(text)
}

/**
 * 把库里那段 JSON 解析成配置数组。容错读取：整段坏了 → 空数组；单条坏了 → 丢掉那一条。
 */
export function parseAiConfigs(raw: unknown): { list: AiConfig[]; dropped: number } {
  if (typeof raw !== 'string' || raw.trim() === '') return { list: [], dropped: 0 }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { list: [], dropped: 1 }
  }
  if (!Array.isArray(parsed)) return { list: [], dropped: 1 }

  const list: AiConfig[] = []
  const taken: string[] = []
  let dropped = 0
  for (const entry of parsed) {
    const item = entry as Partial<AiConfig> | null
    const id = item && isAiConfigId(item.id) ? item.id : null
    const baseUrl = item ? sanitizeBaseUrl(item.baseUrl) : null
    const model = item ? sanitizeModel(item.model) : null
    if (!id || !baseUrl || !model || taken.includes(id)) {
      dropped += 1
      continue
    }
    taken.push(id)
    list.push({
      id,
      name: sanitizeConfigName(item?.name),
      baseUrl,
      model,
      updatedAt: typeof item?.updatedAt === 'string' && item.updatedAt.length <= 40 ? item.updatedAt : new Date(0).toISOString()
    })
  }
  list.sort((a, b) => (a.updatedAt === b.updatedAt ? a.id.localeCompare(b.id) : a.updatedAt < b.updatedAt ? 1 : -1))
  return { list: list.slice(0, MAX_AI_CONFIGS), dropped }
}

/**
 * 给界面看的"地址+模型"一行摘要（不含任何密钥）。
 * 阶段 T12 的错误文案里会用到它，好让主人知道"刚才测的是哪个地址"。
 */
export function describeConfig(config: AiConfig): string {
  return `${config.name}（${config.baseUrl} · ${config.model}）`
}
