/**
 * 网关层自检（P4/P5 之前先把"对外唯一出口"的地基钉住）
 *
 * 跑法：npm run test:gateway
 *   —— 用 esbuild 把本文件打进临时 CJS，再用普通 node.exe 跑（网关层不 import electron，
 *      所以不需要 electron 的 ABI，也不该需要；下面第 11 条断言就是钉这一点的）。
 *
 * 这些测试**不出网**：所有 HTTP 都走注入的假 transport。
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { classifyStatus, requestWithPolicy } from '../http'
import type { HttpRequest, HttpResponse, HttpTransport } from '../http'
import { GatewayError } from '../types'
import { createChatGateway, estimateTokens } from '../chat'
import { probeComfyUi } from '../comfyui'
import { createUsageCounter } from '../usage'
import { redactSecret } from '../redact'
import { createGatewayRuntime } from '../index'

const GATEWAY_DIR = process.env.MYAVE_GATEWAY_SRC ?? join(process.cwd(), 'src', 'main', 'gateway')

/** 造一个按脚本回应的假 transport；记录它收到的每一个请求 */
function fakeTransport(
  responder: (req: HttpRequest, call: number) => HttpResponse | Promise<HttpResponse>
): { transport: HttpTransport; calls: HttpRequest[] } {
  const calls: HttpRequest[] = []
  return {
    calls,
    transport: {
      async request(req: HttpRequest): Promise<HttpResponse> {
        calls.push(req)
        return responder(req, calls.length)
      }
    }
  }
}

function jsonResponse(status: number, body: unknown): HttpResponse {
  return { status, headers: { 'content-type': 'application/json' }, bodyText: JSON.stringify(body) }
}

/** 永不 resolve、只在 abort 时 reject 的 transport（验超时），并记录被调用次数 */
function hangingTransport(): { transport: HttpTransport; calls: number[] } {
  const calls: number[] = []
  return {
    calls,
    transport: {
      request(_req: HttpRequest, signal: AbortSignal): Promise<HttpResponse> {
        calls.push(calls.length + 1)
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          })
        })
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 1. HTTP 状态码 -> 错误分类（决定要不要重试）
// ---------------------------------------------------------------------------
test('classifyStatus 把状态码分成可重试/不可重试两类', () => {
  assert.equal(classifyStatus(200), null)
  assert.equal(classifyStatus(204), null)
  assert.equal(classifyStatus(401), 'auth')
  assert.equal(classifyStatus(403), 'auth')
  assert.equal(classifyStatus(429), 'rate-limit')
  assert.equal(classifyStatus(500), 'server')
  assert.equal(classifyStatus(503), 'server')
  assert.equal(classifyStatus(400), 'protocol')
  assert.equal(classifyStatus(404), 'protocol')
})

// ---------------------------------------------------------------------------
// 2. 重试策略：5xx 重试 2 次（共 3 次尝试）后成功
// ---------------------------------------------------------------------------
test('requestWithPolicy：5xx 重试 2 次（P2-T12「重试 2 次生效」）', async () => {
  const { transport, calls } = fakeTransport((_req, call) =>
    call < 3 ? jsonResponse(500, { error: 'boom' }) : jsonResponse(200, { ok: true })
  )
  const result = await requestWithPolicy({
    transport,
    request: { url: 'https://example.test/v1/models' },
    sleep: async () => undefined
  })
  assert.equal(result.ok, true)
  assert.equal(calls.length, 3)
  assert.equal(result.meta.attempts, 3)
})

test('requestWithPolicy：401 不重试（重试也还是没权限，白等）', async () => {
  const { transport, calls } = fakeTransport(() => jsonResponse(401, { error: 'bad key' }))
  const result = await requestWithPolicy({
    transport,
    request: { url: 'https://example.test/v1/models' },
    sleep: async () => undefined
  })
  assert.equal(result.ok, false)
  assert.equal(calls.length, 1)
  assert.equal(result.ok === false && result.error.kind, 'auth')
  assert.equal(result.ok === false && result.error.retryable, false)
})

test('requestWithPolicy：尝试次数上限被尊重', async () => {
  const { transport, calls } = fakeTransport(() => jsonResponse(503, {}))
  const result = await requestWithPolicy({
    transport,
    request: { url: 'https://example.test/v1/models' },
    maxAttempts: 2,
    sleep: async () => undefined
  })
  assert.equal(result.ok, false)
  assert.equal(calls.length, 2)
  assert.equal(result.ok === false && result.error.kind, 'server')
})

// ---------------------------------------------------------------------------
// 3. 超时：不许无限等
// ---------------------------------------------------------------------------
test('requestWithPolicy：超时归成 timeout，并且按重试策略重试到上限', async () => {
  const { transport, calls } = hangingTransport()
  const result = await requestWithPolicy({
    transport,
    request: { url: 'https://example.test/v1/models' },
    timeoutMs: 30,
    maxAttempts: 3,
    sleep: async () => undefined
  })
  assert.equal(result.ok, false)
  assert.equal(result.ok === false && result.error.kind, 'timeout')
  assert.equal(result.ok === false && result.error.retryable, true)
  assert.equal(result.meta.attempts, 3)
  assert.equal(calls.length, 3)
})

test('requestWithPolicy：maxAttempts=1 时超时不重试（探测器要的就是这个）', async () => {
  const { transport, calls } = hangingTransport()
  const result = await requestWithPolicy({
    transport,
    request: { url: 'http://127.0.0.1:8188/system_stats' },
    timeoutMs: 30,
    maxAttempts: 1,
    sleep: async () => undefined
  })
  assert.equal(result.ok, false)
  assert.equal(result.meta.attempts, 1)
  assert.equal(calls.length, 1)
})

// ---------------------------------------------------------------------------
// 4. 网络错误（连不上）也算一类，不是"出错了"
// ---------------------------------------------------------------------------
test('requestWithPolicy：传输层抛错归成 network 并可重试', async () => {
  const transport: HttpTransport = {
    async request(): Promise<HttpResponse> {
      throw new Error('connect ECONNREFUSED 127.0.0.1:8188')
    }
  }
  const result = await requestWithPolicy({
    transport,
    request: { url: 'http://127.0.0.1:8188/system_stats' },
    maxAttempts: 2,
    sleep: async () => undefined
  })
  assert.equal(result.ok, false)
  assert.equal(result.ok === false && result.error.kind, 'network')
  assert.equal(result.meta.attempts, 2)
})

// ---------------------------------------------------------------------------
// 5. 脱敏：密钥绝不出现在错误文案与日志里
// ---------------------------------------------------------------------------
test('redactSecret 抹掉密钥，短串不动（免得把正常文字也涂掉）', () => {
  const key = 'sk-live-abcdef1234567890'
  assert.equal(redactSecret(`Bearer ${key}`, [key]), 'Bearer ***')
  assert.equal(redactSecret('Bearer sk-live-abcdef1234567890', [key]), 'Bearer ***')
  assert.equal(redactSecret('正常文案', [key, 'ab', null]), '正常文案')
})

test('requestWithPolicy 的失败文案里不会漏出密钥（Authorization 被脱敏）', async () => {
  const key = 'sk-live-abcdef1234567890'
  const { transport } = fakeTransport(() =>
    jsonResponse(401, { error: { message: `Incorrect API key provided: ${key}` } })
  )
  const logs: string[] = []
  const result = await requestWithPolicy({
    transport,
    request: {
      url: 'https://example.test/v1/models',
      headers: { authorization: `Bearer ${key}` }
    },
    secrets: [key],
    log: (l) => logs.push(l),
    sleep: async () => undefined
  })
  assert.equal(result.ok, false)
  const asText = JSON.stringify(result)
  assert.equal(asText.includes(key), false, '结果里漏了密钥')
  assert.equal(logs.join('\n').includes(key), false, '日志里漏了密钥')
})

// ---------------------------------------------------------------------------
// 6. 聊天适配器：请求体是 OpenAI 兼容形状，密钥只在主进程侧
// ---------------------------------------------------------------------------
test('chat：拼出 OpenAI 兼容请求并解析回复与用量', async () => {
  const key = 'sk-live-abcdef1234567890'
  const { transport, calls } = fakeTransport(() =>
    jsonResponse(200, {
      id: 'chatcmpl-1',
      model: 'gpt-x',
      choices: [{ message: { role: 'assistant', content: '你好呀' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 }
    })
  )
  const usage = createUsageCounter()
  const chat = createChatGateway({
    transport,
    baseUrl: 'https://example.test/v1',
    model: 'gpt-x',
    secretProvider: () => key,
    onUsage: (record) => usage.record(record)
  })

  const result = await chat.complete({ messages: [{ role: 'user', content: '在吗' }], configId: 'default' })
  assert.equal(result.ok, true)
  assert.equal(result.ok === true && result.value.content, '你好呀')
  assert.deepEqual(result.ok === true && result.value.usage, {
    promptTokens: 12,
    completionTokens: 3,
    totalTokens: 15,
    estimated: false
  })

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://example.test/v1/chat/completions')
  assert.equal(calls[0].method, 'POST')
  const sent = JSON.parse(String(calls[0].body))
  assert.equal(sent.model, 'gpt-x')
  assert.deepEqual(sent.messages, [{ role: 'user', content: '在吗' }])
  assert.equal((calls[0].headers ?? {}).authorization, `Bearer ${key}`)

  // 结果对象里绝不能带上密钥
  assert.equal(JSON.stringify(result).includes(key), false, '聊天结果里漏了密钥')
  const snap = usage.snapshot('default')
  assert.equal(snap.requests, 1)
  assert.equal(snap.totalTokens, 15)
  assert.equal(snap.estimated, false)
})

test('chat：没配 Key 时是 config 分类，且不发起任何请求（P2-T10「未配置有引导」）', async () => {
  const { transport, calls } = fakeTransport(() => jsonResponse(200, {}))
  const chat = createChatGateway({
    transport,
    baseUrl: 'https://example.test/v1',
    model: 'gpt-x',
    secretProvider: () => null
  })
  const result = await chat.complete({ messages: [{ role: 'user', content: '在吗' }] })
  assert.equal(result.ok, false)
  assert.equal(result.ok === false && result.error.kind, 'config')
  assert.equal(result.ok === false && result.error.retryable, false)
  assert.equal(calls.length, 0, '未配置时不该发请求')
  assert.match(String(result.ok === false && result.error.message), /API Key|密钥/)
})

test('chat：服务端不给 usage 时按估算口径并标记 estimated（P2-T14 不许伪装精确）', async () => {
  const { transport } = fakeTransport(() =>
    jsonResponse(200, {
      id: 'chatcmpl-2',
      model: 'gpt-x',
      choices: [{ message: { role: 'assistant', content: '嗯' } }]
    })
  )
  const usage = createUsageCounter()
  const chat = createChatGateway({
    transport,
    baseUrl: 'https://example.test/v1',
    model: 'gpt-x',
    secretProvider: () => 'sk-live-abcdef1234567890',
    onUsage: (record) => usage.record(record)
  })
  const result = await chat.complete({ messages: [{ role: 'user', content: '在吗' }], configId: 'c1' })
  assert.equal(result.ok, true)
  assert.equal(result.ok === true && result.value.usage.estimated, true)
  assert.equal(usage.snapshot('c1').estimated, true)
  assert.ok(estimateTokens('你好世界') >= 4)
})

// ---------------------------------------------------------------------------
// 7. ComfyUI 探测：四状态齐备（P5-T01）
// ---------------------------------------------------------------------------
test('comfyui：200 且能解析 = ready', async () => {
  const { transport } = fakeTransport(() =>
    jsonResponse(200, { system: { comfyui_version: '0.3.40' }, devices: [{ name: 'cuda:0' }] })
  )
  const probe = await probeComfyUi({ transport, baseUrl: 'http://127.0.0.1:8188' })
  assert.equal(probe.state, 'ready')
  assert.equal(probe.version, '0.3.40')
  assert.equal(probe.devices, 1)
})

test('comfyui：连不上 = not-running（不是"出错了"）', async () => {
  const transport: HttpTransport = {
    async request(): Promise<HttpResponse> {
      throw new Error('connect ECONNREFUSED 127.0.0.1:8188')
    }
  }
  const probe = await probeComfyUi({ transport, baseUrl: 'http://127.0.0.1:8188' })
  assert.equal(probe.state, 'not-running')
  assert.match(probe.detail, /启动|连接/)
})

test('comfyui：本机没装 = not-installed（靠安装探测回调，不靠猜）', async () => {
  const transport: HttpTransport = {
    async request(): Promise<HttpResponse> {
      throw new Error('connect ECONNREFUSED 127.0.0.1:8188')
    }
  }
  const probe = await probeComfyUi({
    transport,
    baseUrl: 'http://127.0.0.1:8188',
    detectedInstallation: () => false
  })
  assert.equal(probe.state, 'not-installed')
})

test('comfyui：非 200 = error，且探测不重试（不拖慢启动）', async () => {
  const { transport, calls } = fakeTransport(() => jsonResponse(500, {}))
  const probe = await probeComfyUi({ transport, baseUrl: 'http://127.0.0.1:8188' })
  assert.equal(probe.state, 'error')
  assert.equal(calls.length, 1)
})

test('comfyui：超时 = error，且只探一次', async () => {
  const { transport, calls } = hangingTransport()
  const probe = await probeComfyUi({ transport, baseUrl: 'http://127.0.0.1:8188', timeoutMs: 30 })
  assert.equal(probe.state, 'error')
  assert.match(probe.detail, /超时/)
  assert.equal(calls.length, 1)
})

// ---------------------------------------------------------------------------
// 8. 用量统计：按配置筛选、总量、估算标记
// ---------------------------------------------------------------------------
test('usage：按配置筛选 + 估算标记会向上传染', () => {
  const usage = createUsageCounter({ now: () => 1000 })
  usage.record({ configId: 'a', promptTokens: 10, completionTokens: 5, estimated: false })
  usage.record({ configId: 'a', promptTokens: 1, completionTokens: 2, estimated: true })
  usage.record({ configId: 'b', promptTokens: 100, completionTokens: 0, estimated: false })

  const a = usage.snapshot('a')
  assert.equal(a.requests, 2)
  assert.equal(a.totalTokens, 18)
  assert.equal(a.estimated, true, '只要有一条是估算，整体就要标估算')

  const b = usage.snapshot('b')
  assert.equal(b.totalTokens, 100)
  assert.equal(b.estimated, false)

  assert.equal(usage.snapshot(null).totalTokens, 118)
  assert.equal(usage.snapshot(null).requests, 3)
})

test('paid completion never retries an ambiguous server failure, even with GET retry configuration', async () => {
  const { transport, calls } = fakeTransport(() => jsonResponse(503, {}))
  const chat = createChatGateway({ transport, baseUrl: 'https://example.test/v1', model: 'm',
    secretProvider: () => 'secret', maxAttempts: 3, sleep: async () => undefined, log: () => undefined })
  const result = await chat.complete({ messages: [] })
  assert.equal(result.ok, false)
  assert.equal(calls.length, 1)
})

test('timeout settles independently when transport ignores abort', async () => {
  const result = await Promise.race([
    requestWithPolicy({ transport: { request: () => new Promise(() => undefined) },
      request: { url: 'https://example.test' }, timeoutMs: 10, maxAttempts: 1, log: () => undefined }),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 200))
  ])
  assert.notEqual(result, null, 'request stayed pending past its timeout')
  assert.equal(result && !result.ok && result.error.kind, 'timeout')
})

test('invalid timeout and attempt bounds return config without sending a request', async () => {
  for (const field of ['timeoutMs', 'maxAttempts'] as const) {
    for (const value of [NaN, Infinity, -Infinity, 0, -1]) {
      const { transport, calls } = fakeTransport(() => jsonResponse(200, {}))
      const result = await requestWithPolicy({ transport, request: { url: 'https://example.test' },
        [field]: value, log: () => undefined })
      assert.equal(result.ok, false, `${field}=${value} should be rejected`)
      assert.equal(!result.ok && result.error.kind, 'config')
      assert.equal(result.meta.attempts, 0)
      assert.equal(calls.length, 0)
    }
  }
})

test('all policy logs and preconstructed errors redact known secrets', async () => {
  const key = 'sk-review-sentinel'
  const logs: string[] = []
  const { transport } = fakeTransport((_req, call) => {
    if (call === 1) throw new GatewayError('server', key)
    return jsonResponse(200, {})
  })
  await requestWithPolicy({ transport, request: { url: `https://example.test?token=${key}`, headers: { custom: key } },
    secrets: [key], log: (line) => logs.push(line), sleep: async () => undefined })
  assert.equal(logs.join('\n').includes(key), false)
})

test('successful chat and model-list fields do not expose the current secret', async () => {
  const key = 'sk-review-sentinel'
  const { transport } = fakeTransport((req) => req.url.endsWith('/models')
    ? jsonResponse(200, { data: [{ id: key, owned_by: key }] })
    : jsonResponse(200, { id: key, model: key, choices: [{ message: { content: key }, finish_reason: key }] }))
  const chat = createChatGateway({ transport, baseUrl: 'https://example.test/v1', model: 'm', secretProvider: () => key })
  const completion = await chat.complete({ messages: [] })
  const models = await chat.listModels()
  assert.equal(completion.ok, true)
  assert.equal(models.ok, true)
  assert.equal(JSON.stringify([completion, models]).includes(key), false)
})

test('usage totals and timestamps survive detail retention', () => {
  const usage = createUsageCounter({ maxRecords: 2 })
  usage.record({ configId: 'a', promptTokens: 100, completionTokens: 1, estimated: true, at: 10 })
  usage.record({ configId: 'b', promptTokens: 1, completionTokens: 2, estimated: false, at: 20 })
  usage.record({ configId: 'b', promptTokens: 1, completionTokens: 2, estimated: false, at: 30 })
  assert.equal(usage.snapshot().requests, 3)
  assert.equal(usage.snapshot().totalTokens, 107)
  assert.equal(usage.snapshot('a').totalTokens, 101)
  assert.equal(usage.snapshot().estimated, true)
  assert.equal(usage.snapshot().firstAt, 10)
  usage.reset()
  assert.equal(usage.snapshot().totalTokens, 0)
})

test('runtime records completion usage and forwards caller persistence callback once', async () => {
  const { transport } = fakeTransport(() => jsonResponse(200, {
    choices: [{ message: { content: 'hello' } }], usage: { prompt_tokens: 4, completion_tokens: 2 }
  }))
  let saved = 0
  const runtime = createGatewayRuntime({ chat: { transport, baseUrl: 'https://example.test', model: 'm',
    secretProvider: () => 'secret', onUsage: () => { saved += 1 } } })
  await runtime.chat!.complete({ messages: [], configId: 'a' })
  assert.equal(runtime.usage.snapshot('a').totalTokens, 6)
  assert.equal(saved, 1)
})

// ---------------------------------------------------------------------------
// 9-10. 错误对象自身可序列化、分类文案可读
// ---------------------------------------------------------------------------
test('GatewayError 可 JSON 序列化且带分类', () => {
  const err = new GatewayError('timeout', '请求超时（15000ms）')
  assert.equal(err.kind, 'timeout')
  assert.equal(err.retryable, true)
  assert.match(JSON.stringify(err), /timeout/)
})

// ---------------------------------------------------------------------------
// 11. 分层红线：网关层不许 import electron、不许出现任意 SQL 透传
// ---------------------------------------------------------------------------
test('网关层不 import electron，也不出现 runSql 之类的后门', () => {
  const files = readdirSync(GATEWAY_DIR).filter((f) => f.endsWith('.ts'))
  assert.ok(files.length >= 6, '网关层文件太少，检查是不是没落实现')
  for (const file of files) {
    const source = readFileSync(join(GATEWAY_DIR, file), 'utf8')
    assert.equal(/from\s+['"]electron['"]/.test(source), false, `${file} 里 import 了 electron（网关层不许碰 UI/壳）`)
    assert.equal(/runSql|execSql|query\(sql/i.test(source), false, `${file} 里出现了任意 SQL 后门`)
  }
})
