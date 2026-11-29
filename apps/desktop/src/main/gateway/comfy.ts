/**
 * 网关层 · ComfyUI 客户端（DP-03 的「只连不问」客户端）
 *
 * 与 `comfyui.ts`（探测四状态）分工：
 *   - `comfyui.ts`：**探一次**"装没装、起没起"，给界面显示结论，3 秒超时、不重试；
 *   - 本文件：真正**提交任务 / 查任务结果 / 读系统信息**。生成任务是重活，
 *     所以：提交**绝不重试**（重复提交等于重复排队，白等 GPU 时间），超时给足。
 *
 * 契约照端③ `comfy-workbench/docs/ai-context/02-contracts.ts` §2：
 * 我们只用它的公开 HTTP 接口（`/prompt`、`/history/{id}`、`/system_stats`），
 * **不改端③任何东西**，也不在桌宠里重实现它的协议。
 *
 * 分层：本文件在网关层，不许 import electron、不落库、不碰 UI。
 */
import { GatewayError, type GatewayResult } from './types'
import { requestWithPolicy, defaultBinaryTransport } from './http'
import type { HttpTransport, HttpBinaryTransport } from './http'

/** 提交/查询任务的默认超时：生成任务本身很慢，但**这一次 HTTP 调用**不该拖太久 */
export const COMFY_REQUEST_TIMEOUT_MS = 10_000

/** 取图超时：一张 2K 图几 MB，本地回环 20 秒足够；不重试（重试会让"等图"翻倍） */
export const COMFY_VIEW_TIMEOUT_MS = 20_000

/** 一份输出文件（ComfyUI /history 给的三件套） */
export interface ComfyOutputFile {
  filename: string
  /** 子目录（可能为空串；取图时要原样带回 /view） */
  subfolder: string
  /** output / temp / input */
  type: string
}

export interface ComfyClientOptions {
  transport: HttpTransport
  /** ComfyUI 地址，例如 http://127.0.0.1:8188；为空 = 还没配置 */
  baseUrl: string | null
  /** 我们的客户端标识：只收自己提交的任务事件（ComfyUI 按 client_id 分流） */
  clientId?: string
  timeoutMs?: number
  log?: (line: string) => void
  now?: () => number
  /** 取图用的二进制传输层（默认走 fetch + arrayBuffer；自检注入假的） */
  binaryTransport?: HttpBinaryTransport
}

export interface ComfySubmitResult {
  promptId: string
  /** 队列序号，ComfyUI 不一定给 */
  number: number | null
}

export type ComfyHistoryStatus = 'pending' | 'completed' | 'error'

export interface ComfyHistoryEntry {
  promptId: string
  status: ComfyHistoryStatus
  /** 产出的**文件名**（不含服务器绝对路径；界面/后续处理按文件名取件） */
  outputs: string[]
  /** 产出文件的完整三件套（P5-T03 取图要用 subfolder / type，只凭文件名取不到） */
  images: ComfyOutputFile[]
  /** 失败详情（节点 + 异常），给状态机和气泡用 */
  errorDetail: string | null
}

/** 一台计算设备（ComfyUI 的 /system_stats 会给名字与显存） */
export interface ComfyDevice {
  name: string
  /** 设备类型（cuda / mps / cpu …）；对方没给就是 null */
  type: string | null
  /** 显存总量（MB）；对方没给就是 null */
  vramTotalMb: number | null
  /** 显存剩余（MB）；对方没给就是 null */
  vramFreeMb: number | null
}

export interface ComfySystemStats {
  version: string | null
  devices: number | null
  /** 设备明细（P5-T06 的 GPU 档位要用；对方不实现 / 字段缺失时为空数组） */
  deviceList: ComfyDevice[]
}

export interface ComfyClient {
  submit: (graph: unknown) => Promise<GatewayResult<ComfySubmitResult>>
  history: (promptId: string) => Promise<GatewayResult<ComfyHistoryEntry>>
  systemStats: () => Promise<GatewayResult<ComfySystemStats>>
  /**
   * 读一个节点的定义（`/object_info/<class_type>`）。
   * 用途：CheckpointLoaderSimple 的 `ckpt_name` 枚举就是**内核眼里的模型清单** ——
   * 比自己去扫目录准，因为它已经把模型子目录拼进名字里了（如 `SDXL/base.safetensors`）。
   * 老版本内核不认带路径的写法，所以调用方要能接受失败并回退到扫目录。
   */
  objectInfo: (nodeClass: string) => Promise<GatewayResult<Record<string, unknown>>>
  /** 取一张输出图的字节（走 /view；不重试，失败由界面给「重新取图」） */
  readOutput: (file: ComfyOutputFile) => Promise<GatewayResult<{ body: Buffer; contentType: string }>>
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

/** 统一的"地址就绪"检查：没配就返回 config 错，且**不发请求** */
function normalizeBase(baseUrl: string | null): string | null {
  if (baseUrl === null) return null
  const trimmed = baseUrl.trim()
  return trimmed === '' ? null : trimmed.replace(/\/+$/, '')
}

/** 从 ComfyUI 的错误体里抠出能给人看的一句话（抠不到就用状态码） */
function describeFailure(status: number, bodyText: string): string {
  try {
    const root = asRecord(JSON.parse(bodyText))
    const error = root ? asRecord(root.error) : null
    const message = error && typeof error.message === 'string' ? error.message : null
    if (message && message.trim() !== '') return message.trim()
    if (typeof root?.error === 'string' && root.error.trim() !== '') return root.error.trim()
  } catch {
    // 不是 JSON：下面统一给状态码
  }
  return `ComfyUI 返回 HTTP ${status}`
}

export function createComfyClient(options: ComfyClientOptions): ComfyClient {
  const base = normalizeBase(options.baseUrl)
  const timeoutMs = options.timeoutMs ?? COMFY_REQUEST_TIMEOUT_MS
  const binaryTransport = options.binaryTransport ?? defaultBinaryTransport
  const now = options.now ?? (() => Date.now())

  function missingBase(): GatewayError {
    return new GatewayError('config', '还没配置 ComfyUI 地址（去「AI 工作台」填服务地址）')
  }

  /**
   * 发一次请求并按 ComfyUI 的语义解释结果。
   * **maxAttempts=1**：提交与查询都不重试（生成任务重复提交代价高）。
   */
  async function send(
    path: string,
    init: { method: 'GET' | 'POST'; body?: string }
  ): Promise<GatewayResult<{ status: number; text: string }>> {
    const result = await requestWithPolicy({
      transport: options.transport,
      request: {
        url: `${base}${path}`,
        method: init.method,
        timeoutMs,
        ...(init.body === undefined
          ? {}
          : { headers: { 'content-type': 'application/json' }, body: init.body })
      },
      maxAttempts: 1,
      log: options.log,
      now: options.now
    })
    if (!result.ok) return result
    return {
      ok: true,
      value: { status: result.value.status, text: result.value.bodyText },
      meta: result.meta
    }
  }

  return {
    async submit(graph: unknown): Promise<GatewayResult<ComfySubmitResult>> {
      if (base === null) return { ok: false, error: missingBase(), meta: { attempts: 0, durationMs: 0 } }

      const payload: Record<string, unknown> = { prompt: graph }
      if (options.clientId) payload.client_id = options.clientId

      const response = await send('/prompt', { method: 'POST', body: JSON.stringify(payload) })
      if (!response.ok) return response

      if (response.value.status < 200 || response.value.status >= 300) {
        return {
          ok: false,
          error: new GatewayError('protocol', describeFailure(response.value.status, response.value.text), {
            status: response.value.status
          }),
          meta: response.meta
        }
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(response.value.text)
      } catch {
        return {
          ok: false,
          error: new GatewayError('protocol', 'ComfyUI 有响应但不是 JSON（地址可能指向了别的服务）'),
          meta: response.meta
        }
      }
      const root = asRecord(parsed)
      const promptId = root && typeof root.prompt_id === 'string' && root.prompt_id !== '' ? root.prompt_id : null
      if (promptId === null) {
        return {
          ok: false,
          error: new GatewayError('protocol', 'ComfyUI 没给任务号（prompt_id），这次提交不算成功'),
          meta: response.meta
        }
      }
      const number = root && typeof root.number === 'number' && Number.isFinite(root.number) ? root.number : null
      return { ok: true, value: { promptId, number }, meta: response.meta }
    },

    async history(promptId: string): Promise<GatewayResult<ComfyHistoryEntry>> {
      if (base === null) return { ok: false, error: missingBase(), meta: { attempts: 0, durationMs: 0 } }

      const response = await send(`/history/${encodeURIComponent(promptId)}`, { method: 'GET' })
      if (!response.ok) return response
      if (response.value.status < 200 || response.value.status >= 300) {
        return {
          ok: false,
          error: new GatewayError('protocol', describeFailure(response.value.status, response.value.text), {
            status: response.value.status
          }),
          meta: response.meta
        }
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(response.value.text)
      } catch {
        return {
          ok: false,
          error: new GatewayError('protocol', 'ComfyUI 有响应但不是 JSON（地址可能指向了别的服务）'),
          meta: response.meta
        }
      }

      const root = asRecord(parsed)
      const entry = root ? asRecord(root[promptId]) : null
      // 历史里还没有这条 = 还在队列/执行中 —— 如实报 pending，不假装完成
      if (!entry) {
        return {
          ok: true,
          value: { promptId, status: 'pending', outputs: [], images: [], errorDetail: null },
          meta: response.meta
        }
      }

      const status = asRecord(entry.status)
      const statusStr = status && typeof status.status_str === 'string' ? status.status_str : ''
      const files = collectOutputFiles(entry.outputs)
      const outputs = dedupeNames(files.map((file) => file.filename))

      if (statusStr === 'error') {
        return {
          ok: true,
          value: { promptId, status: 'error', outputs, images: files, errorDetail: describeExecutionError(status) },
          meta: response.meta
        }
      }
      if (statusStr === 'success' || (status && status.completed === true)) {
        return { ok: true, value: { promptId, status: 'completed', outputs, images: files, errorDetail: null }, meta: response.meta }
      }
      return { ok: true, value: { promptId, status: 'pending', outputs, images: files, errorDetail: null }, meta: response.meta }
    },

    async objectInfo(nodeClass: string): Promise<GatewayResult<Record<string, unknown>>> {
      if (base === null) return { ok: false, error: missingBase(), meta: { attempts: 0, durationMs: 0 } }

      const response = await send(`/object_info/${encodeURIComponent(nodeClass)}`, { method: 'GET' })
      if (!response.ok) return response
      if (response.value.status < 200 || response.value.status >= 300) {
        return {
          ok: false,
          error: new GatewayError('protocol', describeFailure(response.value.status, response.value.text), {
            status: response.value.status
          }),
          meta: response.meta
        }
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(response.value.text)
      } catch {
        return {
          ok: false,
          error: new GatewayError('protocol', 'ComfyUI 有响应但不是 JSON（地址可能指向了别的服务）'),
          meta: response.meta
        }
      }
      const root = asRecord(parsed)
      if (!root) {
        return {
          ok: false,
          error: new GatewayError('protocol', '节点定义不是对象'),
          meta: response.meta
        }
      }
      return { ok: true, value: root, meta: response.meta }
    },

    async systemStats(): Promise<GatewayResult<ComfySystemStats>> {
      if (base === null) return { ok: false, error: missingBase(), meta: { attempts: 0, durationMs: 0 } }

      const response = await send('/system_stats', { method: 'GET' })
      if (!response.ok) return response
      if (response.value.status < 200 || response.value.status >= 300) {
        return {
          ok: false,
          error: new GatewayError('protocol', describeFailure(response.value.status, response.value.text), {
            status: response.value.status
          }),
          meta: response.meta
        }
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(response.value.text)
      } catch {
        return {
          ok: false,
          error: new GatewayError('protocol', 'ComfyUI 有响应但不是 JSON（地址可能指向了别的服务）'),
          meta: response.meta
        }
      }
      const root = asRecord(parsed)
      const system = root ? asRecord(root.system) : null
      const version =
        system && typeof system.comfyui_version === 'string'
          ? system.comfyui_version
          : root && typeof root.comfyui_version === 'string'
            ? root.comfyui_version
            : null
      const rawDevices = root && Array.isArray(root.devices) ? root.devices : []
      const deviceList: ComfyDevice[] = rawDevices.map((item) => {
        const device = asRecord(item)
        const name = device && typeof device.name === 'string' ? device.name : '未命名设备'
        const type = device && typeof device.type === 'string' ? device.type : null
        // ComfyUI 给的是字节；这里统一换成 MB（向下取整，够显示用了）
        const toMb = (value: unknown): number | null =>
          typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value / 1024 / 1024) : null
        const vramTotalMb = device ? toMb(device.vram_total) : null
        const vramFreeMb = device ? toMb(device.vram_free) : null
        return { name, type, vramTotalMb, vramFreeMb }
      })
      return {
        ok: true,
        value: { version, devices: rawDevices.length, deviceList },
        meta: response.meta
      }
    },

    async readOutput(file: ComfyOutputFile): Promise<GatewayResult<{ body: Buffer; contentType: string }>> {
      if (base === null) return { ok: false, error: missingBase(), meta: { attempts: 0, durationMs: 0 } }
      const startedAt = now()
      const query =
        `filename=${encodeURIComponent(file.filename)}` +
        `&subfolder=${encodeURIComponent(file.subfolder)}` +
        `&type=${encodeURIComponent(file.type)}`
      const controller = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, COMFY_VIEW_TIMEOUT_MS)

      const meta = (): { attempts: number; durationMs: number } => ({
        attempts: 1,
        durationMs: Math.max(0, now() - startedAt)
      })

      try {
        const response = await binaryTransport.requestBinary(
          { url: `${base}/view?${query}`, method: 'GET', timeoutMs: COMFY_VIEW_TIMEOUT_MS },
          controller.signal
        )
        if (response.status < 200 || response.status >= 300) {
          return {
            ok: false,
            error: new GatewayError('protocol', `取图失败：ComfyUI 返回 HTTP ${response.status}`, {
              status: response.status
            }),
            meta: meta()
          }
        }
        if (response.body.length === 0) {
          return { ok: false, error: new GatewayError('protocol', '取图失败：ComfyUI 返回了空文件'), meta: meta() }
        }
        return {
          ok: true,
          value: {
            body: response.body,
            contentType: response.headers['content-type'] ?? 'application/octet-stream'
          },
          meta: meta()
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err)
        return {
          ok: false,
          error: timedOut
            ? new GatewayError('timeout', '取图超时（图太大或 ComfyUI 忙）', { cause: err })
            : new GatewayError('network', `取图失败：${message}`, { cause: err }),
          meta: meta()
        }
      } finally {
        clearTimeout(timer)
      }
    }
  }
}

/**
 * 从 outputs 里取出**文件三件套**（filename + subfolder + type）。
 * 有意不给服务器绝对路径：渲染层/状态机不需要知道磁盘布局，给了反而是越权信息。
 * 同一张图可能挂在多个节点下，按三件套去重。
 */
function collectOutputFiles(outputs: unknown): ComfyOutputFile[] {
  const root = asRecord(outputs)
  if (!root) return []
  const files: ComfyOutputFile[] = []
  for (const value of Object.values(root)) {
    const node = asRecord(value)
    if (!node) continue
    for (const key of ['images', 'gifs', 'videos', 'audio']) {
      const list = node[key]
      if (!Array.isArray(list)) continue
      for (const item of list) {
        const file = asRecord(item)
        const filename = file && typeof file.filename === 'string' ? file.filename : null
        if (!filename || filename === '') continue
        const subfolder = file && typeof file.subfolder === 'string' ? file.subfolder : ''
        const type = file && typeof file.type === 'string' && file.type !== '' ? file.type : 'output'
        if (!files.some((known) => known.filename === filename && known.subfolder === subfolder && known.type === type)) {
          files.push({ filename, subfolder, type })
        }
      }
    }
  }
  return files
}

/** 文件名去重（界面那行「输出文件」还是只显示名字） */
function dedupeNames(names: string[]): string[] {
  const seen: string[] = []
  for (const name of names) {
    if (!seen.includes(name)) seen.push(name)
  }
  return seen
}

/** 从 status.messages 里找 execution_error，拼一句能给人看的失败原因 */
function describeExecutionError(status: Record<string, unknown> | null): string | null {
  const messages = status && Array.isArray(status.messages) ? status.messages : null
  if (!messages) return null
  for (const item of messages) {
    if (!Array.isArray(item) || item.length < 2) continue
    const [kind, payload] = item as [unknown, unknown]
    if (kind !== 'execution_error') continue
    const info = asRecord(payload)
    if (!info) continue
    const nodeType = typeof info.node_type === 'string' ? info.node_type : ''
    const nodeId = typeof info.node_id === 'string' || typeof info.node_id === 'number' ? String(info.node_id) : ''
    const message =
      typeof info.exception_message === 'string'
        ? info.exception_message
        : typeof info.exception_type === 'string'
          ? info.exception_type
          : '未知错误'
    const where = nodeType ? `${nodeType}${nodeId ? `（节点 ${nodeId}）` : ''}` : '某个节点'
    return `${where} 执行失败：${message}`
  }
  return null
}
