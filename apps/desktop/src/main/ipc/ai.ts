/**
 * IPC · 设置中心（AI 接口配置 / 密钥 / 连通性 / 多配置 / 用量）· P2-T10 ~ P2-T14
 *
 * 七条 invoke，全部语义化：
 *   ai:state       -> AiConfigResult   配置列表 + 生效项 + 每条有没有密钥（**不含密钥**）
 *   ai:save        -> AiConfigResult   存配置（可选同时存密钥；密钥只进加密存储，永不回显）
 *   ai:remove      -> AiConfigResult   删配置（连密钥一起删）
 *   ai:activate    -> AiConfigResult   切换生效配置（立刻重建网关）
 *   ai:forget-key  -> AiConfigResult   只删密钥、保留配置
 *   ai:test        -> AiTestResponse   一键连通性测试（延迟 + 模型列表；失败给分类文案）
 *   ai:usage       -> AiUsageState     用量（总次数 / token，按配置与按日）
 *
 * 边界（P2-T10/T11 的 forbidden 原文）：**任何形式的密钥回显**都不允许 ——
 * 本文件的返回值里没有任何字段能装下密钥（`hasKey` 是布尔），错误文案也统一过 `redactSecret`。
 */
import { ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import type { AiConfigResult, AiConfigState, AiTestResponse, AiUsageResult, AiUsageState } from '@shared/types'
import { REDACTED } from '@main/gateway'
import { safeText } from '@main/security/log'
import type { AiService } from '@main/ai/service'

/** 把任意异常收成"给人看的、不含内部细节"的一句话（密钥与家目录用户名先脱敏再截断）。 */
function describe(err: unknown): string {
  const message = safeText(err instanceof Error ? err.message : String(err))
  return message.length > 240 ? message.slice(0, 240) : message
}

function requireService(service: AiService | null): AiService {
  if (!service) throw new Error('接口配置功能未就绪（主进程还没建好配置存储）')
  return service
}

/** 用量状态：把 service 的三问拼成界面直接用的一份。 */
function usageState(service: AiService, configs: AiConfigState): AiUsageState {
  const overall = service.usage(null)
  return {
    overall,
    byConfig: configs.list.map((config) => ({
      configId: config.id,
      label: config.name,
      snapshot: service.usage(config.id)
    })),
    daily: service.usageDaily(14)
  }
}

export function registerAiHandlers(getService: () => AiService | null, getConfigs: () => AiConfigState): () => void {
  const ok = (state: AiConfigState): AiConfigResult => ({ ok: true, state })

  ipcMain.handle(IpcChannel.AiState, (): AiConfigResult => {
    try {
      return ok(requireService(getService()).state())
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.AiSave, (_event, payload: unknown): AiConfigResult => {
    try {
      const input = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
      return ok(
        requireService(getService()).save({
          id: input.id,
          name: input.name,
          baseUrl: input.baseUrl,
          model: input.model,
          // 只有真的传了密钥才动密钥；界面上的密码框默认是空的（不回显），空着就表示不改
          key: typeof input.key === 'string' && input.key.length > 0 ? input.key : undefined
        })
      )
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.AiRemove, (_event, id: unknown): AiConfigResult => {
    try {
      return ok(requireService(getService()).remove(id))
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.AiActivate, (_event, id: unknown): AiConfigResult => {
    try {
      return ok(requireService(getService()).activate(id))
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.AiForgetKey, (_event, id: unknown): AiConfigResult => {
    try {
      return ok(requireService(getService()).forgetKey(id))
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.AiTest, async (_event, id: unknown): Promise<AiTestResponse> => {
    try {
      const service = requireService(getService())
      const result = await service.test(id)
      if (!result.ok) return { ok: false, error: describe(result.error) }
      // 测试结果里的 message 也过一遍脱敏（对方返回的原话可能带 key）
      return { ok: true, result: { ...result.result, message: safeText(result.result.message) || REDACTED } }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.AiUsage, (): AiUsageResult => {
    try {
      const service = requireService(getService())
      return { ok: true, usage: usageState(service, getConfigs()) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.AiState)
    ipcMain.removeHandler(IpcChannel.AiSave)
    ipcMain.removeHandler(IpcChannel.AiRemove)
    ipcMain.removeHandler(IpcChannel.AiActivate)
    ipcMain.removeHandler(IpcChannel.AiForgetKey)
    ipcMain.removeHandler(IpcChannel.AiTest)
    ipcMain.removeHandler(IpcChannel.AiUsage)
  }
}
