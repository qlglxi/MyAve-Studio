/**
 * 网关层 · HTTP 出口（**本应用唯一允许发外部请求的地方**）
 *
 * 统一处理四件事（README 里那四条）：
 *   1. 超时：每个请求都有 AbortController + 定时器，绝不无限等；
 *   2. 重试：只重试"值得重试"的分类（network / timeout / rate-limit / 5xx），默认 1 次 + 2 次重试；
 *   3. 错误归一：HTTP 状态码 / 网络异常 / 超时 / 返回体不符 → 统一成 GatewayError + 分类；
 *   4. 脱敏日志：日志里只有脱敏后的 URL / 请求头 / 截断的响应体。
 *
 * 可测性：传输层是注入的接口（`HttpTransport`），测试用假 transport，**不出网**。
 */
import { GatewayError, RETRYABLE_KINDS } from './types'
import type { GatewayErrorKind, GatewayMeta, GatewayResult } from './types'
import { redactHeaders, redactSecret, truncateForLog } from './redact'

/** 请求（尽量贴合 fetch，但不依赖 fetch 的类型） */
export interface HttpRequest {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
  /** 覆盖默认超时 */
  timeoutMs?: number
}

/** 响应（body 一律按文本拿回来，由各适配器自己解析） */
export interface HttpResponse {
  status: number
  headers: Record<string, string>
  bodyText: string
}

/**
 * 传输层接口。真实实现走 fetch；测试注入假的。
 * `signal` 由 requestWithPolicy 负责在超时时 abort。
 */
export interface HttpTransport {
  request(req: HttpRequest, signal: AbortSignal): Promise<HttpResponse>
}

/** 默认超时：15s（够慢网络，又不至于让人以为卡死） */
export const DEFAULT_TIMEOUT_MS = 15_000
/** 默认尝试次数：1 次正式 + 2 次重试（P2-T12 的验收写着「重试 2 次生效」） */
export const DEFAULT_MAX_ATTEMPTS = 3
/** 退避基数：250ms，之后 500ms（指数退避，别把对方打爆） */
export const DEFAULT_BACKOFF_MS = 250

/** 真实传输层：用运行时自带的 fetch（Node 18+ / Electron 33 都有） */
export const defaultTransport: HttpTransport = {
  async request(req: HttpRequest, signal: AbortSignal): Promise<HttpResponse> {
    const response = await fetch(req.url, {
      method: req.method ?? 'GET',
      headers: req.headers,
      body: req.body,
      signal
    })
    const bodyText = await response.text()
    const headers: Record<string, string> = {}
    response.headers.forEach((value, name) => {
      headers[name] = value
    })
    return { status: response.status, headers, bodyText }
  }
}

/**
 * 二进制响应（取图用）。
 * 为什么不能复用 text：PNG / JPEG 按 UTF-8 解码会把字节改坏，再写回盘就是一张坏图。
 */
export interface HttpBinaryResponse {
  status: number
  headers: Record<string, string>
  body: Buffer
}

/** 二进制传输层（只在取 ComfyUI 输出图时用） */
export interface HttpBinaryTransport {
  requestBinary(req: HttpRequest, signal: AbortSignal): Promise<HttpBinaryResponse>
}

/** 真实二进制传输层：arrayBuffer 拿字节，不经过任何文本解码 */
export const defaultBinaryTransport: HttpBinaryTransport = {
  async requestBinary(req: HttpRequest, signal: AbortSignal): Promise<HttpBinaryResponse> {
    const response = await fetch(req.url, {
      method: req.method ?? 'GET',
      headers: req.headers,
      signal
    })
    const body = Buffer.from(await response.arrayBuffer())
    const headers: Record<string, string> = {}
    response.headers.forEach((value, name) => {
      headers[name] = value
    })
    return { status: response.status, headers, body }
  }
}

/** HTTP 状态码 → 分类；2xx 返回 null（表示"这不算错误"） */
export function classifyStatus(status: number): GatewayErrorKind | null {
  if (status >= 200 && status < 300) return null
  if (status === 401 || status === 403) return 'auth'
  if (status === 408) return 'timeout'
  if (status === 429) return 'rate-limit'
  if (status >= 500) return 'server'
  return 'protocol'
}

/** 各分类给主人看的话（不许出现「出错了」这种笼统文案） */
export function describeKind(kind: GatewayErrorKind): string {
  switch (kind) {
    case 'config':
      return '还没有配置（缺 API Key 或接口地址）'
    case 'auth':
      return '密钥被拒绝（无效或没有权限）'
    case 'network':
      return '连不上服务（检查网络、代理，或对方是否在运行）'
    case 'timeout':
      return '请求超时'
    case 'rate-limit':
      return '被限流（请求太频繁）'
    case 'server':
      return '服务端出错（对方的问题，稍后重试）'
    case 'protocol':
      return '返回内容不是预期的格式（接口变了或地址不对）'
    case 'canceled':
      return '请求被取消'
  }
}

export interface RequestPolicyOptions {
  transport: HttpTransport
  request: HttpRequest
  /** 默认 DEFAULT_MAX_ATTEMPTS */
  maxAttempts?: number
  /** 默认 DEFAULT_TIMEOUT_MS；request.timeoutMs 优先 */
  timeoutMs?: number
  backoffMs?: number
  /** 已知的密钥（日志脱敏用）——调用方必须把能拿到的都传进来 */
  secrets?: ReadonlyArray<string | null | undefined>
  /** 日志出口；默认写 stderr。测试可传数组收集 */
  log?: (line: string) => void
  /** 睡眠函数（测试注入成 no-op，免得测试真的等退避） */
  sleep?: (ms: number) => Promise<void>
  /** 计时用（测试可注入假时钟） */
  now?: () => number
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** 把底层抛出来的异常归一成 GatewayError */
function normalizeThrown(err: unknown, timedOut: boolean, secrets: ReadonlyArray<string | null | undefined>): GatewayError {
  if (err instanceof GatewayError && !timedOut) {
    return new GatewayError(err.kind, redactSecret(err.message, secrets), { status: err.status })
  }
  const raw = err instanceof Error ? err.message : String(err)
  const message = redactSecret(raw, secrets)
  if (timedOut) return new GatewayError('timeout', `请求超时：${message}`, { cause: err })
  const name = err instanceof Error ? err.name : ''
  if (name === 'AbortError') return new GatewayError('canceled', '请求被取消', { cause: err })
  return new GatewayError('network', `连不上：${message}`, { cause: err })
}

/**
 * 带策略地发一次请求。
 * **任何情况下都不抛错**：失败包成 `{ ok:false, error }`，让调用方自己决定界面怎么显示。
 */
export async function requestWithPolicy(options: RequestPolicyOptions): Promise<GatewayResult<HttpResponse>> {
  const {
    transport,
    request,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    backoffMs = DEFAULT_BACKOFF_MS,
    secrets = [],
    log = (line: string) => process.stderr.write(line + '\n'),
    sleep = defaultSleep,
    now = () => Date.now()
  } = options

  const timeoutMs = request.timeoutMs ?? options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const startedAt = now()
  const attemptsLimit = Math.max(1, Math.floor(maxAttempts))

  // 参数边界：NaN / Infinity / 0 / 负数都算配置错。
  // 不校验的话 setTimeout(NaN) 会退化成"立刻超时"、Infinity 等于没有超时，
  // 而不定数的重试上限会让"最多发几次"这件事失控（付费接口尤其不能这样）。
  const badTimeout = !Number.isFinite(timeoutMs) || timeoutMs <= 0
  // 用原始值判断（不要看夹紧后的 attemptsLimit：0 会被夹成 1，就把非法值放过去了）
  const badAttempts = !Number.isFinite(maxAttempts) || maxAttempts < 1
  if (badTimeout || badAttempts) {
    const detail = badTimeout ? `超时必须是正数毫秒，收到 ${String(timeoutMs)}` : `重试次数必须是正整数，收到 ${String(maxAttempts)}`
    return {
      ok: false,
      error: new GatewayError('config', `网关策略参数不合法：${detail}`),
      meta: { attempts: 0, durationMs: Math.max(0, now() - startedAt) }
    }
  }

  let attempts = 0
  let lastError: GatewayError | null = null

  const meta = (): GatewayMeta => ({ attempts, durationMs: Math.max(0, now() - startedAt) })

  while (attempts < attemptsLimit) {
    attempts += 1
    const controller = new AbortController()
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        reject(new GatewayError('timeout', '请求超时'))
        controller.abort()
      }, timeoutMs)
    })

    try {
      const response = await Promise.race([transport.request(request, controller.signal), timeout])
      const kind = classifyStatus(response.status)
      if (kind === null) {
        if (attempts > 1) log(`[gateway] 第 ${attempts} 次尝试成功：${redactSecret(request.url, secrets)}`)
        return { ok: true, value: response, meta: meta() }
      }
      lastError = new GatewayError(
        kind,
        `${describeKind(kind)}（HTTP ${response.status}）：${truncateForLog(redactSecret(response.bodyText, secrets), 200)}`,
        { status: response.status }
      )
    } catch (err: unknown) {
      lastError = normalizeThrown(err, timedOut, secrets)
    } finally {
      clearTimeout(timer)
    }

    log(
      `[gateway] 第 ${attempts}/${attemptsLimit} 次失败 ${request.method ?? 'GET'} ${redactSecret(request.url, secrets)} ` +
        `headers=${redactSecret(JSON.stringify(redactHeaders(request.headers)), secrets)} kind=${lastError.kind} retryable=${lastError.retryable} ` +
        `msg=${lastError.message}`
    )

    const canRetry = lastError.retryable && RETRYABLE_KINDS.has(lastError.kind) && attempts < attemptsLimit
    if (!canRetry) return { ok: false, error: lastError, meta: meta() }
    await sleep(backoffMs * Math.pow(2, attempts - 1))
  }

  return {
    ok: false,
    error: lastError ?? new GatewayError('network', '请求失败（没有拿到任何响应）'),
    meta: meta()
  }
}
