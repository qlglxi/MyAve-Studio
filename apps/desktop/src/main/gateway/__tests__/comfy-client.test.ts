import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createComfyClient } from '../comfy'
import type { HttpRequest, HttpResponse, HttpTransport } from '../http'

/**
 * ComfyUI 客户端（DP-03 的 gateway/comfy.ts）自检。
 *
 * 全部走**注入的假传输层**，不出网、不需要本机真装 ComfyUI。
 * 契约照端③ `comfy-workbench/docs/ai-context/02-contracts.ts`：
 * 界面/状态机要的是「排队→开始→进度→完成/失败」这四类事件，以及产出文件名与错误详情。
 */

interface Call {
  url: string
  method: string
  body: string | null
}

function fakeTransport(
  handler: (req: HttpRequest, call: number) => HttpResponse | Promise<HttpResponse>
): { transport: HttpTransport; calls: Call[] } {
  const calls: Call[] = []
  const transport: HttpTransport = {
    async request(req: HttpRequest): Promise<HttpResponse> {
      calls.push({ url: req.url, method: req.method ?? 'GET', body: req.body ?? null })
      return handler(req, calls.length)
    }
  }
  return { transport, calls }
}

function json(status: number, payload: unknown): HttpResponse {
  return { status, bodyText: JSON.stringify(payload), headers: {} }
}

const BASE = 'http://127.0.0.1:8188'

test('没配地址时返回 config 错且一个请求都不发', async () => {
  const { transport, calls } = fakeTransport(() => json(200, {}))
  const client = createComfyClient({ transport, baseUrl: null })
  const result = await client.submit({})
  assert.equal(result.ok, false)
  assert.equal(!result.ok && result.error.kind, 'config')
  assert.equal(calls.length, 0)
})

test('提交任务：POST /prompt，带上 prompt 与 client_id，取回 promptId', async () => {
  const { transport, calls } = fakeTransport(() => json(200, { prompt_id: 'p-1', number: 7 }))
  const client = createComfyClient({ transport, baseUrl: BASE, clientId: 'desktop-1' })
  const result = await client.submit({ '3': { class_type: 'KSampler' } })

  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, `${BASE}/prompt`)
  assert.equal(calls[0].method, 'POST')
  const body = JSON.parse(String(calls[0].body))
  assert.deepEqual(body.prompt, { '3': { class_type: 'KSampler' } })
  assert.equal(body.client_id, 'desktop-1', 'client_id 必须是我们的，才能只收自己的进度')
  assert.equal(result.ok && result.value.promptId, 'p-1')
})

test('ComfyUI 报校验失败时，把它的错误原文带给用户（不许吞成「出错了」）', async () => {
  const { transport } = fakeTransport(() =>
    json(400, { error: { type: 'prompt_outputs_failed_validation', message: 'KSampler 缺 model 输入', details: '' } })
  )
  const client = createComfyClient({ transport, baseUrl: BASE })
  const result = await client.submit({})
  assert.equal(result.ok, false)
  assert.equal(!result.ok && result.error.kind, 'protocol')
  assert.match(!result.ok ? result.error.message : '', /缺 model 输入/)
})

test('提交返回体里没有 prompt_id 时算协议错（不拿 undefined 当成功）', async () => {
  const { transport } = fakeTransport(() => json(200, { number: 1 }))
  const client = createComfyClient({ transport, baseUrl: BASE })
  const result = await client.submit({})
  assert.equal(result.ok, false)
  assert.equal(!result.ok && result.error.kind, 'protocol')
})

test('查历史：任务还没跑完时返回 pending，不假装完成', async () => {
  const { transport, calls } = fakeTransport(() => json(200, {}))
  const client = createComfyClient({ transport, baseUrl: BASE })
  const result = await client.history('p-1')
  assert.equal(result.ok, true)
  assert.equal(calls[0].url, `${BASE}/history/p-1`)
  assert.equal(result.ok && result.value.status, 'pending')
  assert.deepEqual(result.ok && result.value.outputs, [])
})

test('查历史：成功后只给出产出文件名，不给服务器绝对路径', async () => {
  const { transport } = fakeTransport(() =>
    json(200, {
      'p-1': {
        status: { status_str: 'success', completed: true, messages: [] },
        outputs: { '9': { images: [{ filename: 'myave_00001_.png', subfolder: '', type: 'output' }] } }
      }
    })
  )
  const client = createComfyClient({ transport, baseUrl: BASE })
  const result = await client.history('p-1')
  assert.equal(result.ok && result.value.status, 'completed')
  assert.deepEqual(result.ok && result.value.outputs, ['myave_00001_.png'])
})

test('查历史：失败时带出节点与异常类型（供状态机提示用）', async () => {
  const { transport } = fakeTransport(() =>
    json(200, {
      'p-2': {
        status: {
          status_str: 'error',
          completed: true,
          messages: [['execution_error', { node_id: '3', node_type: 'KSampler', exception_type: 'RuntimeError', exception_message: 'CUDA out of memory' }]]
        },
        outputs: {}
      }
    })
  )
  const client = createComfyClient({ transport, baseUrl: BASE })
  const result = await client.history('p-2')
  assert.equal(result.ok && result.value.status, 'error')
  assert.match(String(result.ok ? result.value.errorDetail : ''), /CUDA out of memory/)
  assert.match(String(result.ok ? result.value.errorDetail : ''), /KSampler/)
})

test('历史返回不是 JSON 时算协议错（地址可能指到别的服务）', async () => {
  const { transport } = fakeTransport(() => ({ status: 200, bodyText: '<html>hello</html>', headers: {} }))
  const client = createComfyClient({ transport, baseUrl: BASE })
  const result = await client.history('p-1')
  assert.equal(result.ok, false)
  assert.equal(!result.ok && result.error.kind, 'protocol')
})

test('连不上时分类为 network（供状态机显示「连不上」而不是崩）', async () => {
  const { transport } = fakeTransport(() => {
    throw new Error('connect ECONNREFUSED 127.0.0.1:8188')
  })
  const client = createComfyClient({ transport, baseUrl: BASE })
  const result = await client.submit({})
  assert.equal(result.ok, false)
  assert.equal(!result.ok && result.error.kind, 'network')
})

test('system_stats：解析版本与设备数', async () => {
  const { transport, calls } = fakeTransport(() =>
    json(200, { system: { comfyui_version: '0.3.40' }, devices: [{ name: 'cuda:0' }] })
  )
  const client = createComfyClient({ transport, baseUrl: BASE })
  const result = await client.systemStats()
  assert.equal(calls[0].url, `${BASE}/system_stats`)
  assert.equal(result.ok && result.value.version, '0.3.40')
  assert.equal(result.ok && result.value.devices, 1)
})

test('地址尾部多余的斜杠不会拼出 //prompt', async () => {
  const { transport, calls } = fakeTransport(() => json(200, { prompt_id: 'p-9' }))
  const client = createComfyClient({ transport, baseUrl: BASE + '///' })
  await client.submit({})
  assert.equal(calls[0].url, `${BASE}/prompt`)
})

test('提交失败不重试（生成任务重复提交等于重复排队，钱与时间都白花）', async () => {
  const { transport, calls } = fakeTransport(() => json(500, { error: 'boom' }))
  const client = createComfyClient({ transport, baseUrl: BASE })
  const result = await client.submit({})
  assert.equal(result.ok, false)
  assert.equal(calls.length, 1, '付费/重活类请求只发一次')
})
