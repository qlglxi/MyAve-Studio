/**
 * AI 配置服务（P2-T10 ~ P2-T14 的主进程侧胶水）
 *
 * 把三样东西拼起来 —— **配置（settings 表里的非密钥部分）**、
 * **密钥（P1-T06 的加密存储）**、**网关（chat.ts）** —— 并对外提供：
 *   · `state()`    ：配置列表 + 生效项 + 每条有没有密钥（**永远不含密钥明文**）
 *   · `save()`     ：存配置（可选同时存密钥）
 *   · `remove()`   ：删配置（**连密钥一起删**，不留孤儿密文）
 *   · `activate()` ：切换生效配置 → 立刻重建网关（"切换即时生效"就落在这里）
 *   · `test()`     ：一键连通性测试（P2-T12：/models + 一次最小 chat，分四类错误文案）
 *   · `usage()`    ：用量（P2-T14：从库里读累计，掺过估算就带 estimated）
 *
 * 三条红线：
 *   1. **密钥只在主进程内流动**：只有这里能取到明文，且只交给网关的 `secretProvider`；
 *      本文件所有对外返回值与日志都不含密钥（自检里有一条专门盯这件事）。
 *   2. 没配好（缺地址 / 缺密钥 / 加密通道不可用）时**不抛异常**，如实回报状态，
 *      让界面显示"未配置 + 引导"而不是空白页。
 *   3. 任何对外错误文案都过 `safeText`（P2-T11：日志与错误里不回显密钥，家目录用户名也打码）。
 *
 * 本文件不 import electron（库句柄、加密存储、网关工厂都是注入的），所以能在 `npm test` 里跑。
 */
import type { Database } from 'better-sqlite3'
import {
  describeConfig,
  looksLikeSecret,
  type AiConfig,
  type AiConfigState,
  type AiTestResult
} from '../../shared/ai-config'
import type { ChatGateway } from '../gateway/chat'
import type { UsageSnapshot } from '../gateway/usage'
import { forgetSecret, logSafe, rememberSecret, safeText } from '../security/log'
import {
  deleteAiConfig,
  describeAiConfigState,
  findAiConfig,
  readAiConfigs,
  saveAiConfig,
  setActiveAiConfig
} from '../data/ai-config'
import {
  accumulate,
  configSnapshot,
  dailySnapshots,
  overallSnapshot,
  readUsageStats,
  writeUsageStats
} from '../data/usage'

/** 只读密钥的端口（实现放在壳层：它才知道文件路径与 safeStorage）。 */
export interface SecretPort {
  has: (configId: string) => boolean
  loadInternal: (configId: string) => string | null
  save: (configId: string, key: string) => void
  delete: (configId: string) => boolean
  /** 加密通道本身可不可用（Windows 上总是可用；别的平台可能不是） */
  available: () => boolean
}

export interface AiServiceOptions {
  /** 库句柄（可能还没就绪 → 所有操作如实报"未就绪"） */
  getDb: () => Database | null
  /** 密钥存储（可能还没就绪） */
  getSecrets: () => SecretPort | null
  /** 建网关（注入以便自检用假网关） */
  createGateway: (options: { config: AiConfig; secret: string; configId: string; onUsage: (record: UsageInput) => void }) => ChatGateway
  /** 网关重建之后的回调（壳层据此更新"聊天能力已配置"的对外描述） */
  onGatewayChanged?: (gateway: ChatGateway | null, configId: string | null) => void
  /** 日志出口（默认 process.stdout.write；脱敏在这里做） */
  log?: (line: string) => void
  /** 计时（自检可注入） */
  now?: () => number
}

/** 用量记录（网关回调的形状） */
export interface UsageInput {
  configId: string
  promptTokens: number
  completionTokens: number
  estimated: boolean
  at?: number
}

export interface AiService {
  /** 配置状态（含 hasKey / encryptionAvailable，不含密钥） */
  state: () => AiConfigState
  /** 存配置（`key` 传了才动密钥；传空串 = 不动） */
  save: (input: { id?: unknown; name?: unknown; baseUrl: unknown; model: unknown; key?: unknown }) => AiConfigState
  /** 删配置（连密钥一起删） */
  remove: (id: unknown) => AiConfigState
  /** 切换生效配置（会重建网关） */
  activate: (id: unknown) => AiConfigState
  /** 删掉某条配置的密钥（保留配置本身） */
  forgetKey: (id: unknown) => AiConfigState
  /** 一键连通性测试（P2-T12）。不传 id 就测当前生效那条 */
  test: (id?: unknown) => Promise<{ ok: true; result: AiTestResult } | { ok: false; error: string }>
  /** 用量：不传 configId = 全部合计 */
  usage: (configId?: string | null) => UsageSnapshot
  /** 最近几天的按日用量（新的在前） */
  usageDaily: (days?: number) => Array<{ day: string; snapshot: UsageSnapshot }>
  /** 当前网关（没配好就是 null；P4 聊天会用它） */
  currentGateway: () => ChatGateway | null
  /** 当前生效的配置（没有就是 null） */
  currentConfig: () => AiConfig | null
  /** 网关回调入口：累加 + 落库 */
  recordUsage: (record: UsageInput) => void
  /**
   * 按当前生效配置重建网关。
   * 启动时**要显式调一次**（那时还没有任何 save/activate），
   * 否则"上次配好、这次开机"的状态会一直停在 unconfigured。
   */
  refresh: () => void
}

export function createAiService(options: AiServiceOptions): AiService {
  const now = options.now ?? (() => Date.now())
  // 默认出口走全局脱敏钩子（P2-T11）：任何一行日志都会先把已知密钥与家目录用户名打码。
  const log = options.log ?? ((line: string) => logSafe(line, 'ai'))

  let gateway: ChatGateway | null = null
  let gatewayConfigId: string | null = null

  function db(): Database {
    const handle = options.getDb()
    if (!handle) throw new Error('数据库还没就绪，接口配置暂时用不了')
    return handle
  }

  function secrets(): SecretPort {
    const port = options.getSecrets()
    if (!port) throw new Error('密钥存储还没就绪，暂时存不了密钥')
    return port
  }

  function hasKeyMap(list: AiConfig[]): Record<string, boolean> {
    const port = options.getSecrets()
    const map: Record<string, boolean> = {}
    for (const config of list) {
      let present = false
      if (port) {
        try {
          present = port.has(config.id)
        } catch {
          // 读不出来的密钥（换机器 / 换用户）按"没有"处理，界面会看到未配置 —— 并会在测试时报明确原因
          present = false
        }
      }
      map[config.id] = present
    }
    return map
  }

  function encryptionAvailable(): boolean {
    const port = options.getSecrets()
    if (!port) return false
    try {
      return port.available()
    } catch {
      return false
    }
  }

  /** 组装给渲染层的状态（不含密钥） */
  function state(): AiConfigState {
    const handle = options.getDb()
    if (!handle) {
      return { list: [], activeId: null, hasKey: {}, encryptionAvailable: false, notice: '数据库还没就绪，接口配置暂时用不了。' }
    }
    const current = readAiConfigs(handle)
    return describeAiConfigState(handle, hasKeyMap(current.list), encryptionAvailable())
  }

  /**
   * 按当前生效配置重建网关。
   * 这就是"切换即时生效"的落点：切配置 → 立刻换掉网关对象（地址、模型、密钥全换），
   * 而不是等下次启动。任何一步不满足（没配置 / 没密钥 / 加密通道不可用）就置空，
   * 界面据此显示"未配置有引导"。
   */
  function rebuildGateway(): void {
    const handle = options.getDb()
    const port = options.getSecrets()
    gateway = null
    gatewayConfigId = null
    if (!handle || !port) {
      options.onGatewayChanged?.(null, null)
      return
    }
    const { activeId } = readAiConfigs(handle)
    if (!activeId) {
      options.onGatewayChanged?.(null, null)
      return
    }
    const config = findAiConfig(handle, activeId)
    if (!config) {
      options.onGatewayChanged?.(null, null)
      return
    }
    let secret: string | null = null
    try {
      secret = port.loadInternal(activeId)
    } catch (err: unknown) {
      // 解密失败（换机器 / 换用户 / 文件损坏）：**不静默**，但也不抛给界面，
      // 只把"这条配置没有可用密钥"这个事实反映到状态里（hasKey 会是 false）。
      log(`[ai] 读取密钥失败：${safeText(err instanceof Error ? err.message : String(err))}`)
      secret = null
    }
    if (!secret) {
      options.onGatewayChanged?.(null, null)
      return
    }
    // 把密钥登记进全局脱敏表：此后任何日志/错误文案里出现它都会变成 [已脱敏]（P2-T11）
    rememberSecret(secret)
    const builtFor = activeId
    gateway = options.createGateway({
      config,
      secret,
      configId: activeId,
      onUsage: (record) => recordUsage({ ...record, configId: record.configId || builtFor })
    })
    gatewayConfigId = activeId
    options.onGatewayChanged?.(gateway, gatewayConfigId)
  }

  /**
   * 累加一条用量并落库（P2-T14）。
   * 注意 configId 用的是**当时那条配置的 id**：配置后来被删了，这条记录仍留在
   * 自己的格子里（界面按 id 显示；找不到配置时显示"已删除的配置"）。
   */
  function recordUsage(record: UsageInput): void {
    const handle = options.getDb()
    if (!handle) return
    try {
      const at = record.at ?? now()
      const stats = accumulate(readUsageStats(handle), { ...record, at })
      writeUsageStats(handle, stats)
    } catch (err: unknown) {
      // 落库失败绝不能影响这次请求本身（请求已经成功了）
      log(`[ai] 用量落库失败：${safeText(err instanceof Error ? err.message : String(err))}`)
    }
  }

  return {
    state,

    save(input) {
      const handle = db()
      const config = saveAiConfig(handle, { id: input.id, name: input.name, baseUrl: input.baseUrl, model: input.model })
      // 密钥是可选的：传了才动（传空串等于不改，避免"手一抖把密钥清了"）
      if (input.key !== undefined && input.key !== null && String(input.key).trim() !== '') {
        if (!looksLikeSecret(input.key)) {
          throw new Error('密钥看起来不对（至少 8 个字符，且不能含换行/控制字符）')
        }
        secrets().save(config.id, String(input.key))
      }
      rebuildGateway()
      return state()
    },

    remove(id) {
      const handle = db()
      const config = findAiConfig(handle, String(id))
      deleteAiConfig(handle, id)
      // 连密钥一起删干净：配置没了还留着密文，等于留了个谁也对不上的孤儿。
      // 删之前先把明文读出来（读得到才忘得掉脱敏表里的那一份）。
      if (config) {
        try {
          const port = options.getSecrets()
          const plain = port?.loadInternal(config.id) ?? null
          port?.delete(config.id)
          forgetSecret(plain)
        } catch (err: unknown) {
          log(`[ai] 删除密钥失败：${safeText(err instanceof Error ? err.message : String(err))}`)
        }
      }
      rebuildGateway()
      return state()
    },

    activate(id) {
      const handle = db()
      setActiveAiConfig(handle, id)
      rebuildGateway()
      return state()
    },

    forgetKey(id) {
      const handle = db()
      const config = findAiConfig(handle, String(id))
      if (!config) throw new Error('这条配置不在了')
      try {
        const port = options.getSecrets()
        const plain = port?.loadInternal(config.id) ?? null
        port?.delete(config.id)
        forgetSecret(plain)
      } catch (err: unknown) {
        throw new Error('删除密钥失败：' + safeText(err instanceof Error ? err.message : String(err)))
      }
      rebuildGateway()
      return state()
    },

    async test(id) {
      const handle = options.getDb()
      if (!handle) return { ok: false, error: '数据库还没就绪' }
      const targetId = typeof id === 'string' && id !== '' ? id : readAiConfigs(handle).activeId
      if (!targetId) return { ok: false, error: '还没有生效的接口配置（先在下面存一条并点「用它」）' }
      const config = findAiConfig(handle, targetId)
      if (!config) return { ok: false, error: '这条配置不在了，换一条再试' }

      const port = options.getSecrets()
      let secret: string | null = null
      try {
        secret = port?.loadInternal(config.id) ?? null
      } catch (err: unknown) {
        return { ok: false, error: '密钥读不出来（换机器或换用户之后需要重新填一次）：' + safeText(err instanceof Error ? err.message : String(err)) }
      }
      if (!secret) return { ok: false, error: `「${config.name}」还没有填密钥，先在下面填一次再测` }

      const started = now()
      // 用**临时网关**测：不碰当前生效的那个，测失败也不会把正在用的搞坏
      const testGateway = options.createGateway({
        config,
        secret,
        configId: config.id,
        onUsage: (record) => recordUsage({ ...record, configId: config.id })
      })

      let models: string[] = []
      const listed = await testGateway.listModels({ configId: config.id })
      if (!listed.ok) {
        return { ok: true, result: classifyFailure(listed.error, describeConfig(config), now() - started, 'models') }
      }
      models = listed.value.models.map((entry) => entry.id)

      const chatted = await testGateway.complete({
        messages: [{ role: 'user', content: 'ping' }],
        maxTokens: 1,
        configId: config.id
      })
      const latencyMs = now() - started
      if (!chatted.ok) {
        return { ok: true, result: classifyFailure(chatted.error, describeConfig(config), latencyMs, 'chat') }
      }
      return {
        ok: true,
        result: {
          latencyMs,
          models,
          chatOk: true,
          kind: 'ok',
          message: `连通正常：延迟约 ${latencyMs} ms，服务端给了 ${models.length} 个模型，最小对话也通了。`
        }
      }
    },

    usage(configId) {
      const handle = options.getDb()
      if (!handle) {
        return { configId: configId ?? null, requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: false, firstAt: null, lastAt: null }
      }
      const stats = readUsageStats(handle)
      return configId ? configSnapshot(stats, configId) : overallSnapshot(stats)
    },

    usageDaily(days) {
      const handle = options.getDb()
      if (!handle) return []
      return dailySnapshots(readUsageStats(handle), days ?? 14)
    },

    currentGateway: () => gateway,
    currentConfig: () => {
      const handle = options.getDb()
      if (!handle || !gatewayConfigId) return null
      return findAiConfig(handle, gatewayConfigId)
    },
    recordUsage,
    refresh: rebuildGateway
  }
}

/**
 * 把网关的错误分类映射成 P2-T12 要求的四类**各不相同**的文案。
 * 分类依据是网关早就分好的 `kind`（auth / network / timeout / protocol / …），
 * 只有"模型不存在"需要再细看一层（协议错误里带 404 或提到 model）。
 */
export function classifyFailure(
  error: { kind: string; status?: number | null; message: string },
  target: string,
  latencyMs: number,
  phase: 'models' | 'chat'
): AiTestResult {
  const message = safeText(error.message)
  const base = { latencyMs, models: [] as string[], chatOk: false }
  const where = phase === 'models' ? '拉模型列表' : '发最小对话'
  switch (error.kind) {
    case 'auth':
      return { ...base, kind: 'auth', message: `密钥被拒绝（${where}时 401/403）：检查 Key 是否填对、是否有权限。测的是 ${target}。` }
    case 'network':
      return { ...base, kind: 'unreachable', message: `接口地址不可达（${where}时连不上）：检查地址拼写、网络与代理。测的是 ${target}。` }
    case 'timeout':
      // 两个阶段的重试实情不一样，文案必须照实说：
      // 拉模型列表是 GET，走默认策略（1 + 2 次重试）；发最小对话是付费 POST，
      // 网关侧写死 maxAttempts=1 **不重发**（丢响应不能证明对方没扣费）。
      // 早先这里两种阶段都写"已自动重试 2 次"，对聊天阶段是假话。
      return {
        ...base,
        kind: 'timeout',
        message:
          phase === 'models'
            ? `请求超时（${where}超过等待上限，已自动重试 2 次）：对方太慢或网络不稳。测的是 ${target}。`
            : `请求超时（${where}超过等待上限；这条没有自动重试——付费的对话请求重发可能重复扣费）：对方太慢或网络不稳。测的是 ${target}。`
      }
    case 'rate-limit':
      return { ...base, kind: 'rate-limit', message: `被限流（${where}时 429）：等一会儿再试，或换一条配置。测的是 ${target}。` }
    case 'server':
      return { ...base, kind: 'server', message: `服务端出错（${where}时 5xx，对方的问题）：稍后再试。测的是 ${target}。` }
    case 'config':
      return { ...base, kind: 'config', message: `配置不完整：${message}` }
    case 'protocol':
    default: {
      const looksModelMissing = /model/i.test(message) && (error.status === 404 || error.status === 400 || /not.*found|does not exist|unknown model/i.test(message))
      if (looksModelMissing) {
        return {
          ...base,
          kind: 'model',
          message: `模型不存在（${where}时对方说这个模型名不认识）：到设置里换一个模型名。测的是 ${target}。`
        }
      }
      return {
        ...base,
        kind: 'protocol',
        message: `对方返回的东西不是预期的格式（${where}失败）：多半是地址少了 /v1 或者这不是 OpenAI 兼容接口。测的是 ${target}。原话：${message}`
      }
    }
  }
}
