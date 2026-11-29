/**
 * 网关层 · 聊天适配器（OpenAI 兼容形状，P4 聊天与 P2-T12 连通性都用它）
 *
 * 两件事：
 *   1. `complete()`：发一次对话补全请求，返回归一化后的结果（内容 + 用量 + meta）；
 *   2. `listModels()`：拉模型列表（"测试连接"要显示可用模型 + 延迟）。
 *
 * 红线：
 *   - 密钥**只在主进程内**由 `secretProvider` 取，永不进返回对象、永不进日志；
 *   - 没配 Key 时**不发请求**，直接返回 `config` 分类（P2-T10「未配置有引导」靠它）；
 *   - 服务端没报 usage 时按本地估算，并诚实标 `estimated: true`。
 */
import { requestWithPolicy } from './http'
import { redactSecret } from './redact'
import type { HttpTransport } from './http'
import { GatewayError } from './types'
import type { GatewayMeta, GatewayResult } from './types'
import type { UsageRecord } from './usage'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ChatRequest {
  messages: ChatMessage[]
  /** 覆盖默认模型 */
  model?: string
  temperature?: number
  maxTokens?: number
  /** 归属哪套配置（用量统计分组用） */
  configId?: string
}

/** 用量（`estimated` 说明这些数字是本地估的，不是服务端报的） */
export interface ChatUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  estimated: boolean
}

export interface ChatResult {
  content: string
  usage: ChatUsage
  model: string
  id: string | null
  finishReason: string | null
}

export interface ModelListEntry {
  id: string
  ownedBy: string | null
}

export interface ChatGatewayOptions {
  transport: HttpTransport
  /** 接口根地址，例如 https://api.example.com/v1（不含 /chat/completions） */
  baseUrl: string
  /** 默认模型名 */
  model: string
  /** 取密钥的唯一入口：主进程内从 DPAPI 取（P1-T06）。返回 null = 未配置 */
  secretProvider: (configId?: string) => string | null
  timeoutMs?: number
  maxAttempts?: number
  backoffMs?: number
  log?: (line: string) => void
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** 记用量（P2-T14）；不传就不统计 */
  onUsage?: (record: Omit<UsageRecord, 'at'> & { at?: number }) => void
}

export interface ChatGateway {
  complete: (request: ChatRequest) => Promise<GatewayResult<ChatResult>>
  listModels: (context?: { configId?: string }) => Promise<GatewayResult<{ models: ModelListEntry[] }>>
}

/** 把 baseUrl 与路径拼起来（容忍末尾斜杠） */
function joinUrl(baseUrl: string, path: string): string {
  return baseUrl.replace(/\/+$/, '') + path
}

/**
 * 本地 token 估算（服务端没给 usage 时才用）。
 * 口径写明：CJK 字符按 1 token/字，其余按 4 字符 ≈ 1 token。
 * 这是**估算**，所以调用处一定带 `estimated: true`。
 */
export function estimateTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (const ch of text) {
    if (/[\u3000-\u9fff\uff00-\uffef]/.test(ch)) cjk += 1
    else other += 1
  }
  return cjk + Math.ceil(other / 4)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function pickNumber(source: Record<string, unknown> | null, key: string): number | null {
  if (!source) return null
  const raw = source[key]
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) return Number(raw)
  return null
}

export function createChatGateway(options: ChatGatewayOptions): ChatGateway {
  const { transport, baseUrl, model, secretProvider, onUsage } = options

  /** 统一的"密钥/地址就绪"检查：没配就返回 config 错误，且**不发出任何请求** */
  function requireSecret(configId?: string): { ok: true; secret: string } | { ok: false; error: GatewayError } {
    if (!baseUrl || baseUrl.trim() === '') {
      return { ok: false, error: new GatewayError('config', '还没配置接口地址（Base URL）') }
    }
    const secret = secretProvider(configId)
    if (!secret || secret.trim() === '') {
      return { ok: false, error: new GatewayError('config', '还没配置 API Key，去「设置中心 → API 配置」填一个') }
    }
    return { ok: true, secret }
  }

  return {
    async complete(request: ChatRequest): Promise<GatewayResult<ChatResult>> {
      const ready = requireSecret(request.configId)
      if (!ready.ok) {
        return { ok: false, error: ready.error, meta: { attempts: 0, durationMs: 0 } }
      }
      const secret = ready.secret
      const targetModel = request.model ?? model
      const body: Record<string, unknown> = {
        model: targetModel,
        messages: request.messages
      }
      if (typeof request.temperature === 'number') body.temperature = request.temperature
      if (typeof request.maxTokens === 'number') body.max_tokens = request.maxTokens

      const result = await requestWithPolicy({
        transport,
        request: {
          url: joinUrl(baseUrl, '/chat/completions'),
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${secret}`
          },
          body: JSON.stringify(body),
          timeoutMs: options.timeoutMs
        },
        // A lost response cannot prove a paid completion was not already processed.
        maxAttempts: 1,
        backoffMs: options.backoffMs,
        secrets: [secret],
        log: options.log,
        sleep: options.sleep,
        now: options.now
      })

      if (!result.ok) return { ok: false, error: result.error, meta: result.meta }

      let parsed: unknown
      try {
        parsed = JSON.parse(result.value.bodyText)
      } catch {
        return {
          ok: false,
          error: new GatewayError('protocol', '返回内容不是 JSON（接口地址可能指错了）'),
          meta: result.meta
        }
      }

      const root = asRecord(parsed)
      const choices = root && Array.isArray(root.choices) ? root.choices : null
      const first = choices && choices.length > 0 ? asRecord(choices[0]) : null
      const message = first ? asRecord(first.message) : null
      const content = message && typeof message.content === 'string' ? message.content : null
      if (content === null) {
        return {
          ok: false,
          error: new GatewayError('protocol', '返回体里找不到 choices[0].message.content'),
          meta: result.meta
        }
      }

      const usageRecord = root ? asRecord(root.usage) : null
      const promptTokens = pickNumber(usageRecord, 'prompt_tokens')
      const completionTokens = pickNumber(usageRecord, 'completion_tokens')
      const estimated = promptTokens === null || completionTokens === null
      const usage: ChatUsage = estimated
        ? {
            promptTokens: estimateTokens(request.messages.map((m) => m.content).join('\n')),
            completionTokens: estimateTokens(content),
            totalTokens: 0,
            estimated: true
          }
        : {
            promptTokens: promptTokens as number,
            completionTokens: completionTokens as number,
            totalTokens: pickNumber(usageRecord, 'total_tokens') ?? (promptTokens as number) + (completionTokens as number),
            estimated: false
          }
      if (estimated) usage.totalTokens = usage.promptTokens + usage.completionTokens

      if (onUsage) {
        onUsage({
          configId: request.configId ?? 'default',
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          estimated: usage.estimated
        })
      }

      return {
        ok: true,
        value: {
          content: redactSecret(content, [secret]),
          usage,
          model: redactSecret(root && typeof root.model === 'string' ? root.model : targetModel, [secret]),
          id: root && typeof root.id === 'string' ? redactSecret(root.id, [secret]) : null,
          finishReason: first && typeof first.finish_reason === 'string' ? redactSecret(first.finish_reason, [secret]) : null
        },
        meta: result.meta as GatewayMeta
      }
    },

    async listModels(context): Promise<GatewayResult<{ models: ModelListEntry[] }>> {
      const ready = requireSecret(context?.configId)
      if (!ready.ok) {
        return { ok: false, error: ready.error, meta: { attempts: 0, durationMs: 0 } }
      }
      const secret = ready.secret
      const result = await requestWithPolicy({
        transport,
        request: {
          url: joinUrl(baseUrl, '/models'),
          method: 'GET',
          headers: { authorization: `Bearer ${secret}` },
          timeoutMs: options.timeoutMs
        },
        maxAttempts: options.maxAttempts,
        backoffMs: options.backoffMs,
        secrets: [secret],
        log: options.log,
        sleep: options.sleep,
        now: options.now
      })
      if (!result.ok) return { ok: false, error: result.error, meta: result.meta }

      let parsed: unknown
      try {
        parsed = JSON.parse(result.value.bodyText)
      } catch {
        return { ok: false, error: new GatewayError('protocol', '模型列表不是 JSON'), meta: result.meta }
      }
      const root = asRecord(parsed)
      const data = root && Array.isArray(root.data) ? root.data : null
      if (!data) {
        return { ok: false, error: new GatewayError('protocol', '返回体里没有 data 数组'), meta: result.meta }
      }
      const models: ModelListEntry[] = []
      for (const item of data) {
        const entry = asRecord(item)
        if (entry && typeof entry.id === 'string') {
          models.push({ id: redactSecret(entry.id, [secret]),
            ownedBy: typeof entry.owned_by === 'string' ? redactSecret(entry.owned_by, [secret]) : null })
        }
      }
      return { ok: true, value: { models }, meta: result.meta }
    }
  }
}
