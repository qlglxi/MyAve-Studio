/**
 * 网关层 · 公共类型（P3~P5 的对外唯一出口用这套词汇）
 *
 * 分层依据：docs/arch/01-layering.md
 *   「网关管"出得去"」——所有对外请求都从这里走，统一超时 / 重试 / 错误归一 / 脱敏日志。
 *   本层**不许** import electron、不许碰 UI、不许落库（要存东西交回 main 走 data 层）。
 */

/**
 * 错误分类。**分类不是为了好看，是为了决定"要不要重试"和"给主人看什么话"**：
 * 「出错了」这种笼统文案在 P2-T12 里是被明文禁止的。
 */
export type GatewayErrorKind =
  /** 还没配置（缺 API Key / 缺 Base URL）——不该重试，该引导主人去配置 */
  | 'config'
  /** 密钥无效 / 没有权限（401、403）——重试没用 */
  | 'auth'
  /** 连不上（DNS、拒绝连接、断网）——可重试 */
  | 'network'
  /** 超时——可重试 */
  | 'timeout'
  /** 被限流（429）——可重试（P2-T12 的重试主要就是为它和 5xx 准备） */
  | 'rate-limit'
  /** 服务端 5xx——可重试 */
  | 'server'
  /** 协议不符（4xx / 返回体不是我们认识的形状）——重试没用，是代码或接口变了 */
  | 'protocol'
  /** 主动取消——不重试 */
  | 'canceled'

/** 哪些分类值得重试（唯一真相源，测试逐条钉住） */
export const RETRYABLE_KINDS: ReadonlySet<GatewayErrorKind> = new Set<GatewayErrorKind>([
  'network',
  'timeout',
  'rate-limit',
  'server'
])

/** 归一化后的错误。**message 里绝不许出现密钥**（调用方负责把 secrets 传进来脱敏）。 */
export class GatewayError extends Error {
  readonly kind: GatewayErrorKind
  readonly retryable: boolean
  /** HTTP 状态码（没有就是 null，比如连不上） */
  readonly status: number | null

  constructor(kind: GatewayErrorKind, message: string, options: { status?: number | null; cause?: unknown } = {}) {
    super(message)
    this.name = 'GatewayError'
    this.kind = kind
    this.retryable = RETRYABLE_KINDS.has(kind)
    this.status = options.status ?? null
    if (options.cause !== undefined) this.cause = options.cause
  }

  /** 便于写日志 / 过 IPC 的结构化形状（不含 cause，免得把底层堆栈里的敏感值带出去） */
  toJSON(): { name: string; kind: GatewayErrorKind; retryable: boolean; status: number | null; message: string } {
    return {
      name: this.name,
      kind: this.kind,
      retryable: this.retryable,
      status: this.status,
      message: this.message
    }
  }
}

/** 一次请求的统计（重试了几次、花了多久）——界面要显示"延迟"就靠它 */
export interface GatewayMeta {
  attempts: number
  durationMs: number
}

/** 统一返回形状：调用方先看 ok，再取 value / error —— 不用 try/catch 满天飞 */
export type GatewayResult<T> =
  | { ok: true; value: T; meta: GatewayMeta }
  | { ok: false; error: GatewayError; meta: GatewayMeta }

/** 一次出网请求的元信息（给服务端用） */
export interface GatewayContext {
  /** 归属哪套配置（P2-T13 多配置），用量统计要按它分组 */
  configId?: string
}
