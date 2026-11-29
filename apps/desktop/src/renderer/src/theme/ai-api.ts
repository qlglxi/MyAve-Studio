/**
 * AI 配置的 IPC 桥（P2-T10 ~ T14 界面半）
 *
 * 只做一件事：把 preload 暴露的 `window.myave.*Ai*` 包成组合式函数认的接口。
 * 真正的状态机在 `composables/useAiConfig.ts`（可注入假 api 自检），
 * 这里只负责"通道通不通"和"preload 没加载时的兜底"。
 *
 * 边界（照抄 preload 的注释，别松）：
 *   · 密钥只进不出：`save()` 可以把 key 送进主进程，但**任何返回里都没有密钥**；
 *   · 界面能看到的只有 `hasKey[id]` 这个布尔。
 */
import type { AiConfigResult, AiTestResponse, AiUsageResult } from '@shared/ai-config'

/** 渲染层拿不到 window.myave 时的兜底（理论上不该发生；发生了也不能白屏） */
function unavailable(): { ok: false; error: string } {
  return { ok: false, error: '应用接口没准备好（preload 未加载）' }
}

export interface AiApi {
  state: () => Promise<AiConfigResult>
  save: (input: {
    id?: string
    name?: string
    baseUrl: string
    model: string
    key?: string
  }) => Promise<AiConfigResult>
  remove: (id: string) => Promise<AiConfigResult>
  activate: (id: string) => Promise<AiConfigResult>
  forgetKey: (id: string) => Promise<AiConfigResult>
  test: (id?: string) => Promise<AiTestResponse>
  usage: () => Promise<AiUsageResult>
}

export const aiApi: AiApi = {
  state() {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.getAiConfig()
  },

  save(input) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.saveAiConfig(input)
  },

  remove(id) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.removeAiConfig(id)
  },

  activate(id) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.activateAiConfig(id)
  },

  forgetKey(id) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.forgetAiKey(id)
  },

  test(id) {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.testAiConnection(id)
  },

  usage() {
    if (!window.myave) return Promise.resolve(unavailable())
    return window.myave.getAiUsage()
  }
}
