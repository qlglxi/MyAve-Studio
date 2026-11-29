/**
 * 网关层出口（对外只有这一份面）
 *
 * 用法（主进程内）：
 *   const gateway = createGatewayRuntime()
 *   gateway.usage.record(...)         // 用量
 *   gateway.chat?.complete(...)       // 聊天（未配置时为 null，界面据此显示引导）
 *
 * 分层红线（docs/arch/01-layering.md）：
 *   - 本层**不 import electron**（有自检逐文件钉住这一点）；
 *   - 不碰 UI、不落库；需要存的东西（用量、配置）交回 main 走 data 层；
 *   - 渲染层永远拿不到密钥，也拿不到"任意 URL 请求"的能力。
 */
import { createUsageCounter } from './usage'
import type { UsageCounter } from './usage'
import { createChatGateway } from './chat'
import type { ChatGateway, ChatGatewayOptions } from './chat'
import { COMFYUI_PROBE_TIMEOUT_MS, probeComfyUi } from './comfyui'

export { GatewayError, RETRYABLE_KINDS } from './types'
export type {
  GatewayContext,
  GatewayErrorKind,
  GatewayMeta,
  GatewayResult
} from './types'
export { classifyStatus, describeKind, defaultTransport, requestWithPolicy, DEFAULT_MAX_ATTEMPTS, DEFAULT_TIMEOUT_MS } from './http'
export type { HttpRequest, HttpResponse, HttpTransport, RequestPolicyOptions } from './http'
export { REDACTED, redactHeaders, redactSecret, truncateForLog } from './redact'
export { createChatGateway, estimateTokens } from './chat'
export type {
  ChatGateway,
  ChatGatewayOptions,
  ChatMessage,
  ChatRequest,
  ChatResult,
  ChatUsage,
  ModelListEntry
} from './chat'
export { COMFYUI_PROBE_TIMEOUT_MS, probeComfyUi } from './comfyui'
export type { ComfyUiProbeOptions, ComfyUiProbeResult, ComfyUiState } from './comfyui'
export { createUsageCounter } from './usage'
export type { UsageCounter, UsageRecord, UsageSnapshot } from './usage'

/** 网关具备什么能力（给状态条 / 设置页显示，不含任何密钥） */
export interface GatewayCapabilities {
  /** 聊天是否可用：连 Base URL 和 Key 都齐了才算 configured */
  chat: 'configured' | 'unconfigured'
  /** ComfyUI 最近一次探测结论（没探过就是 unprobed） */
  comfyui: 'ready' | 'not-running' | 'not-installed' | 'error' | 'unprobed'
}

export interface GatewayRuntime {
  usage: UsageCounter
  /** 聊天网关。没配好时是 null —— 界面据此显示"未配置有引导"而不是报错 */
  chat: ChatGateway | null
  /** 探测 ComfyUI（P5-T01 用） */
  probeComfyUi: typeof probeComfyUi
  /** 记下最近一次 ComfyUI 探测结论，供能力描述使用 */
  rememberComfyUiState: (state: GatewayCapabilities['comfyui']) => void
  describe: () => GatewayCapabilities
}

export interface GatewayRuntimeOptions {
  /** 建聊天网关所需的全部依赖；不传 = 聊天能力未配置 */
  chat?: ChatGatewayOptions
  usage?: UsageCounter
}

/**
 * 建网关运行时。
 * **注意**：这里不做任何网络请求（探测要显式调用 probeComfyUi），
 * 免得启动路径被外部服务拖住（P5-T01「探测不拖慢启动」）。
 */
export function createGatewayRuntime(options: GatewayRuntimeOptions = {}): GatewayRuntime {
  const usage = options.usage ?? createUsageCounter()
  let comfyuiState: GatewayCapabilities['comfyui'] = 'unprobed'
  const chat = options.chat ? createChatGateway({
    ...options.chat,
    onUsage(record): void {
      usage.record(record)
      options.chat?.onUsage?.(record)
    }
  }) : null

  return {
    usage,
    chat,
    probeComfyUi,
    rememberComfyUiState(state): void {
      comfyuiState = state
    },
    describe(): GatewayCapabilities {
      return {
        chat: chat ? 'configured' : 'unconfigured',
        comfyui: comfyuiState
      }
    }
  }
}

/** 探测超时的默认值再导一次，方便壳层配节流时引用同一份常量 */
export { COMFYUI_PROBE_TIMEOUT_MS as DEFAULT_COMFYUI_PROBE_TIMEOUT_MS }
