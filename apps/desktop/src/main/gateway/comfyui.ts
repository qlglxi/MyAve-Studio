/**
 * 网关层 · ComfyUI 探测（P5-T01 的四状态机）
 *
 * 四个状态（界面对应四套文案，**任何状态都不许白屏**）：
 *   ready         就绪：能连上，且返回体里有版本 / 设备信息
 *   not-running   未启动：本机装了，但服务没起（连接被拒）
 *   not-installed 未安装：本机没装（由壳层的安装探测回调告诉我们，**不靠猜**）
 *   error         异常：连上了但返回不对，或者超时
 *
 * 红线（P5-T01 forbidden）：
 *   - **不许用长超时阻塞启动** → 默认 3s，且**不重试**（探测失败就如实报，重试会把启动拖慢）；
 *   - 同一时刻只探一次（调用方负责节流），本层不做后台轮询。
 */
import { requestWithPolicy } from './http'
import type { HttpTransport } from './http'

export type ComfyUiState = 'ready' | 'not-running' | 'not-installed' | 'error'

export interface ComfyUiProbeResult {
  state: ComfyUiState
  /** 给人看的一句话（界面直接用，不用再拼文案） */
  detail: string
  /** 探测耗时（毫秒），界面显示"检测耗时" */
  latencyMs: number
  /** ComfyUI 版本（ready 时才可能有） */
  version: string | null
  /** 设备数（ready 时才可能有；显卡/CPU 数量） */
  devices: number | null
  /** 探测用的地址，便于主人核对 */
  baseUrl: string | null
}

export interface ComfyUiProbeOptions {
  transport: HttpTransport
  /** ComfyUI 地址，例如 http://127.0.0.1:8188；为空 = 还没配置过 */
  baseUrl?: string | null
  /** 覆盖超时（默认 3000ms，启动路径上必须短） */
  timeoutMs?: number
  /**
   * 本机是否装了 ComfyUI 的**实体探测**（由壳层传进来：找安装目录 / 注册表 / 可执行文件）。
   * 这是唯一能区分「未安装」和「未启动」的依据 —— 不许凭连接失败就猜成未安装。
   */
  detectedInstallation?: () => boolean
  log?: (line: string) => void
  now?: () => number
}

/** 启动路径上的探测超时：必须短（P5-T01「不要用长超时阻塞启动」） */
export const COMFYUI_PROBE_TIMEOUT_MS = 3_000

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

/**
 * 探一次 ComfyUI。**永不抛错**：任何意外都归到某个状态里，界面照着渲染即可。
 */
export async function probeComfyUi(options: ComfyUiProbeOptions): Promise<ComfyUiProbeResult> {
  const { transport, detectedInstallation } = options
  const baseUrl = options.baseUrl && options.baseUrl.trim() !== '' ? options.baseUrl.trim() : null
  const timeoutMs = options.timeoutMs ?? COMFYUI_PROBE_TIMEOUT_MS
  const start = (options.now ?? (() => Date.now()))()

  const base: Omit<ComfyUiProbeResult, 'state' | 'detail' | 'version' | 'devices'> = {
    latencyMs: 0,
    baseUrl
  }
  const finish = (
    state: ComfyUiState,
    detail: string,
    extra: { version?: string | null; devices?: number | null } = {}
  ): ComfyUiProbeResult => ({
    ...base,
    state,
    detail,
    version: extra.version ?? null,
    devices: extra.devices ?? null,
    latencyMs: Math.max(0, (options.now ?? (() => Date.now()))() - start)
  })

  // 先问"装没装"：没装就不用发请求了（也不需要主人开服务）
  if (detectedInstallation && !detectedInstallation()) {
    return finish('not-installed', '本机没找到 ComfyUI —— 去「AI 工作台」按引导装官方桌面版')
  }
  if (!baseUrl) {
    return finish(
      detectedInstallation ? 'not-running' : 'not-installed',
      detectedInstallation
        ? '本机装了 ComfyUI，但还没填服务地址 / 服务没起来'
        : '还没找到 ComfyUI —— 去「AI 工作台」按引导装官方桌面版'
    )
  }

  const result = await requestWithPolicy({
    transport,
    request: { url: baseUrl.replace(/\/+$/, '') + '/system_stats', method: 'GET', timeoutMs },
    // 探测**不重试**：失败就如实报，重试只会把启动拖慢
    maxAttempts: 1,
    log: options.log,
    now: options.now
  })

  if (!result.ok) {
    if (result.error.kind === 'network') {
      return finish('not-running', 'ComfyUI 没在运行（' + baseUrl + ' 连不上）—— 启动它再点一次检测')
    }
    if (result.error.kind === 'timeout') {
      return finish('error', `ComfyUI 探测超时（超过 ${timeoutMs}ms 没回）`)
    }
    return finish('error', result.error.message)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(result.value.bodyText)
  } catch {
    return finish('error', 'ComfyUI 有响应但不是 JSON（地址可能指向了别的服务）', {})
  }
  const root = asRecord(parsed)
  const system = root ? asRecord(root.system) : null
  const version =
    system && typeof system.comfyui_version === 'string'
      ? system.comfyui_version
      : root && typeof root.comfyui_version === 'string'
        ? root.comfyui_version
        : null
  const devices = root && Array.isArray(root.devices) ? root.devices.length : null

  return finish('ready', version ? `ComfyUI 就绪（v${version}）` : 'ComfyUI 就绪', { version, devices })
}
