/**
 * AI 接口配置 · settings 表读写（P2-T10 / P2-T13）
 *
 * 两个固定键：
 *   · `ai.configs` —— 已保存的配置（JSON 数组，读的时候逐条过白名单；**里面没有密钥**）
 *   · `ai.active`  —— 当前生效的配置 id（`none` = 还没配过）
 *
 * 密钥**不在这个文件里**：它走 P1-T06 的加密通道（main/data/secrets.ts 的 SecretStore），
 * 只有 main/ai/service.ts 会把两边拼起来，而且只给网关用。
 */
import type { Database } from 'better-sqlite3'
import {
  MAX_AI_CONFIGS,
  isAiConfigId,
  makeAiConfigId,
  parseAiConfigs,
  sanitizeBaseUrl,
  sanitizeConfigName,
  sanitizeModel,
  type AiConfig,
  type AiConfigState
} from '../../shared/ai-config'

export const AI_CONFIGS_KEY = 'ai.configs'
export const AI_ACTIVE_KEY = 'ai.active'
/** 没有生效配置时的哨兵值。 */
export const NO_AI_CONFIG = 'none'

function getSetting(db: Database, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: unknown } | undefined
  if (!row || row.value === null || row.value === undefined) return null
  return String(row.value)
}

function putSetting(db: Database, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(key, value)
}

function deleteSetting(db: Database, key: string): void {
  db.prepare('DELETE FROM settings WHERE key = ?').run(key)
}

/** 读配置列表 + 当前生效 id（**不含密钥**；hasKey / encryptionAvailable 由 service 层补）。 */
export function readAiConfigs(db: Database): { list: AiConfig[]; activeId: string | null; dropped: number; activeRaw: string | null } {
  const parsed = parseAiConfigs(getSetting(db, AI_CONFIGS_KEY))
  const activeRaw = getSetting(db, AI_ACTIVE_KEY)
  const activeId = isAiConfigId(activeRaw) && parsed.list.some((item) => item.id === activeRaw) ? activeRaw : null
  return { list: parsed.list, activeId, dropped: parsed.dropped, activeRaw }
}

/**
 * 存一套配置：传 id 就是覆盖（改名 / 改地址 / 改默认模型），不传就是新建。
 * **密钥不在这里处理**（由 service 层交给 SecretStore）。
 */
export function saveAiConfig(
  db: Database,
  input: { id?: unknown; name?: unknown; baseUrl: unknown; model: unknown }
): AiConfig {
  const baseUrl = sanitizeBaseUrl(input.baseUrl)
  if (baseUrl === null) throw new Error('接口地址只认 http / https，且不能带用户名密码、查询串或 # 片段')
  const model = sanitizeModel(input.model)
  if (model === null) throw new Error('默认模型名不能为空（只允许字母数字与 . _ : - /）')

  const current = readAiConfigs(db)
  const updating = isAiConfigId(input.id) ? input.id : null
  const existing = updating ? current.list.find((item) => item.id === updating) : undefined
  if (updating && !existing) throw new Error('要覆盖的配置不在了（可能刚被删过），请重新存为一条新配置')
  if (!updating && current.list.length >= MAX_AI_CONFIGS) {
    throw new Error(`最多存 ${MAX_AI_CONFIGS} 套配置，先删一套再存`)
  }

  const config: AiConfig = {
    id: existing ? existing.id : makeAiConfigId(current.list.map((item) => item.id)),
    name: sanitizeConfigName(input.name, current.list.length + 1),
    baseUrl,
    model,
    updatedAt: new Date().toISOString()
  }
  const next = [config, ...current.list.filter((item) => item.id !== config.id)]
  putSetting(db, AI_CONFIGS_KEY, JSON.stringify(next.slice(0, MAX_AI_CONFIGS)))
  // 存完就选中它：主人的动作是"我配好了，用起来"
  putSetting(db, AI_ACTIVE_KEY, config.id)
  return config
}

/** 删一套配置。删掉正在用的那套时，选择跟着落地。 */
export function deleteAiConfig(db: Database, id: unknown): void {
  if (!isAiConfigId(id)) throw new Error('要删的是哪一条配置？id 不认识')
  const current = readAiConfigs(db)
  if (!current.list.some((item) => item.id === id)) throw new Error('这条配置已经不在了（可能刚被删过）')

  const next = current.list.filter((item) => item.id !== id)
  if (next.length === 0) deleteSetting(db, AI_CONFIGS_KEY)
  else putSetting(db, AI_CONFIGS_KEY, JSON.stringify(next))
  if (current.activeId === id) putSetting(db, AI_ACTIVE_KEY, NO_AI_CONFIG)
}

/** 选用 / 停用某套配置（`none` = 取消生效，界面回到"未配置有引导"）。 */
export function setActiveAiConfig(db: Database, id: unknown): string | null {
  if (id === null || id === undefined || id === NO_AI_CONFIG) {
    putSetting(db, AI_ACTIVE_KEY, NO_AI_CONFIG)
    return null
  }
  if (!isAiConfigId(id)) throw new Error('要用的配置 id 不认识')
  const current = readAiConfigs(db)
  if (!current.list.some((item) => item.id === id)) throw new Error('这条配置不在了，换一条再试')
  putSetting(db, AI_ACTIVE_KEY, id)
  return id
}

/** 取某套配置（找不到返回 null）。 */
export function findAiConfig(db: Database, id: string): AiConfig | null {
  return readAiConfigs(db).list.find((item) => item.id === id) ?? null
}

/** 组装给渲染层看的完整状态（hasKey 由调用方从加密存储读出来传进来）。 */
export function describeAiConfigState(db: Database, hasKey: Record<string, boolean>, encryptionAvailable: boolean): AiConfigState {
  const current = readAiConfigs(db)
  let notice: string | null = null
  if (current.dropped > 0) {
    notice = `有 ${current.dropped} 条接口配置读不出来（已忽略，不影响其它功能）。`
  } else if (current.activeRaw !== null && current.activeRaw !== NO_AI_CONFIG && current.activeId === null) {
    notice = '上次生效的那条接口配置找不到了，已先按"未配置"处理。'
  }
  return {
    list: current.list,
    activeId: current.activeId,
    hasKey,
    encryptionAvailable,
    notice
  }
}
