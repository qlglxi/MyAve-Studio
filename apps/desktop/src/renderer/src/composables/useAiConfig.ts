/**
 * 设置中心 · AI 接口配置的状态机（P2-T10 ~ T14 界面半）
 *
 * 真相源在主进程（settings 表里的非密钥部分 + 加密存储里的密钥 + 用量表），
 * 本文件只是它的一份**响应式镜像**：所有动作都走 `aiApi`，成功后一律用主进程返回的
 * `state` 覆盖本地镜像 —— 绝不"本地先改一笔、再假设主进程也改了"。
 *
 * 三条规矩：
 *   1. **界面里没有密钥**：draft.key 只在新填时存在，保存成功后立刻清空；
 *      列表里只显示 hasKey 的布尔。
 *   2. 删除是不可撤销的 → 由视图层二次确认，本文件只负责执行。
 *   3. 用量读不出来时显示错误，**不许把 0 当成"没用过"**。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import type { AiConfig, AiConfigState, AiTestResult, AiUsageState } from '@shared/ai-config'
import { aiApi, type AiApi } from '@renderer/theme/ai-api'

/** 表单草稿。id 为 null = 正在新建一份。 */
export interface AiDraft {
  id: string | null
  name: string
  baseUrl: string
  model: string
  key: string
}

export interface AiConfigView {
  /** 已保存的配置（最新的在前） */
  list: Ref<AiConfig[]>
  /** 当前生效的配置 id；null = 还没配过 */
  activeId: Ref<string | null>
  /** 每个配置有没有存过密钥（布尔） */
  hasKey: Ref<Record<string, boolean>>
  /** 加密通道本身可不可用 */
  encryptionAvailable: Ref<boolean>
  /** 主进程给的提示（读不出来的条目之类） */
  notice: Ref<string | null>
  /** 最近一次操作的错误；null = 没错 */
  error: Ref<string | null>
  /** 正在跟主进程说话 */
  busy: Ref<boolean>
  /** 表单草稿 */
  draft: Ref<AiDraft>
  /** 草稿是不是在改一条已有的（不是新建） */
  editing: ComputedRef<boolean>
  /** 正在生效的那条配置（找不到就是 null） */
  active: ComputedRef<AiConfig | null>
  /** 一键测试的结果；null = 还没测过 */
  testResult: Ref<AiTestResult | null>
  /** 测试通道本身的错误（不是"连通失败"，而是根本没测成） */
  testError: Ref<string | null>
  /** 正在测试 */
  testing: Ref<boolean>
  /** 用量（null = 还没拉过） */
  usage: Ref<AiUsageState | null>
  /** 用量读取失败的原因 */
  usageError: Ref<string | null>
  /** 正在拉用量 */
  loadingUsage: Ref<boolean>
  /** 拉一次配置状态 */
  load: () => Promise<void>
  /** 把某条配置装进表单（改） */
  edit: (config: AiConfig) => void
  /** 清空表单（新建） */
  startNew: () => void
  /** 保存表单（id 有值 = 覆盖，null = 新建） */
  submit: () => Promise<boolean>
  /** 删一条（连密钥一起删；二次确认在视图层做） */
  remove: (id: string) => Promise<void>
  /** 启用一条（立刻重建网关） */
  activate: (id: string) => Promise<void>
  /** 只删密钥、保留配置 */
  forgetKey: (id: string) => Promise<void>
  /** 一键测试；不传 id 就测当前生效那条 */
  runTest: (id?: string) => Promise<void>
  /** 拉用量 */
  loadUsage: () => Promise<void>
}

function emptyDraft(): AiDraft {
  return { id: null, name: '', baseUrl: '', model: '', key: '' }
}

/** 允许注入 api 便于自检（默认走真实 preload 桥） */
export function createAiConfig(api: AiApi = aiApi): AiConfigView {
  const list = ref<AiConfig[]>([])
  const activeId = ref<string | null>(null)
  const hasKey = ref<Record<string, boolean>>({})
  const encryptionAvailable = ref(false)
  const notice = ref<string | null>(null)
  const error = ref<string | null>(null)
  const busy = ref(false)
  const draft = ref<AiDraft>(emptyDraft())
  const testResult = ref<AiTestResult | null>(null)
  const testError = ref<string | null>(null)
  const testing = ref(false)
  const usage = ref<AiUsageState | null>(null)
  const usageError = ref<string | null>(null)
  const loadingUsage = ref(false)

  const editing = computed(() => draft.value.id !== null)
  const active = computed(() => list.value.find((item) => item.id === activeId.value) ?? null)

  /** 用主进程返回的状态覆盖本地镜像 */
  function apply(state: AiConfigState): void {
    list.value = state.list
    activeId.value = state.activeId
    hasKey.value = state.hasKey
    encryptionAvailable.value = state.encryptionAvailable
    notice.value = state.notice
  }

  async function run(action: () => Promise<{ ok: true; state: AiConfigState } | { ok: false; error: string }>): Promise<boolean> {
    busy.value = true
    error.value = null
    try {
      const result = await action()
      if (result.ok) {
        apply(result.state)
        return true
      }
      error.value = result.error
      return false
    } catch (err: unknown) {
      error.value = err instanceof Error ? err.message : String(err)
      return false
    } finally {
      busy.value = false
    }
  }

  async function load(): Promise<void> {
    await run(() => api.state())
  }

  return {
    list,
    activeId,
    hasKey,
    encryptionAvailable,
    notice,
    error,
    busy,
    draft,
    editing,
    active,
    testResult,
    testError,
    testing,
    usage,
    usageError,
    loadingUsage,

    load,
    edit: (config) => {
      draft.value = { id: config.id, name: config.name, baseUrl: config.baseUrl, model: config.model, key: '' }
      error.value = null
    },
    startNew: () => {
      draft.value = emptyDraft()
      error.value = null
    },

    async submit(): Promise<boolean> {
      const current = draft.value
      const ok = await run(() =>
        api.save({
          id: current.id ?? undefined,
          name: current.name,
          baseUrl: current.baseUrl,
          model: current.model,
          // 空串 = 不改密钥（不是"把密钥清空"）；真要清空请用「忘记密钥」
          key: current.key === '' ? undefined : current.key
        })
      )
      if (ok) {
        // 保存成功后**立刻清掉草稿里的密钥**，界面上不再持有它
        const savedId = current.id
        draft.value = { id: savedId, name: current.name, baseUrl: current.baseUrl, model: current.model, key: '' }
      }
      return ok
    },

    remove: async (id) => {
      await run(() => api.remove(id))
      if (draft.value.id === id) draft.value = emptyDraft()
    },
    activate: async (id) => {
      await run(() => api.activate(id))
    },
    forgetKey: async (id) => {
      await run(() => api.forgetKey(id))
    },

    async runTest(id?: string): Promise<void> {
      testing.value = true
      testError.value = null
      testResult.value = null
      try {
        const result = await api.test(id)
        if (result.ok) testResult.value = result.result
        else testError.value = result.error
      } catch (err: unknown) {
        testError.value = err instanceof Error ? err.message : String(err)
      } finally {
        testing.value = false
      }
    },

    async loadUsage(): Promise<void> {
      loadingUsage.value = true
      usageError.value = null
      try {
        const result = await api.usage()
        if (result.ok) usage.value = result.usage
        else usageError.value = result.error
      } catch (err: unknown) {
        usageError.value = err instanceof Error ? err.message : String(err)
      } finally {
        loadingUsage.value = false
      }
    }
  }
}

/** 页面级单例（多个组件共用同一份状态） */
let shared: AiConfigView | null = null

export function useAiConfig(): AiConfigView {
  if (!shared) shared = createAiConfig()
  return shared
}

/** 测试用：重置单例 */
export function resetAiConfigForTest(): void {
  shared = null
}
