/**
 * 背景图状态（P2-T06 的界面半）
 *
 * 真相源是**库里的 settings 行**（`background.current`），本文件只是它的响应式镜像：
 * 每次操作都拿主进程回的整份 state 覆盖本地，**不在前端自己推演**（推演就会和库不一致）。
 *
 * 两条不许含糊的地方：
 *   1. 失败必须留在界面上（`error` 非 null 就照实显示），不许悄悄回滚成"看起来成功了"；
 *   2. 图片取不到（`available: false`）时**必须画占位**，不许出破图、不许留空白 ——
 *      这是任务书 P2-T06 的 forbidden 原文。
 */
import { reactive, ref, type Ref } from 'vue'
import type { BackgroundSlot, BackgroundState } from '@shared/backgrounds'
import { backgroundApi, type BackgroundApi } from '@renderer/theme/background-api'

export interface BackgroundsView {
  /** 可选清单（内置两套恒在最前） */
  slots: Ref<BackgroundSlot[]>
  /** 当前实际生效的标识（`none` = 用令牌底色） */
  effective: Ref<string>
  /** 库里存的值原样回报（坏了就是 null，界面如实说） */
  stored: Ref<string | null>
  /** 需要解释一句的话（如"上次选的图不在了"） */
  notice: Ref<string | null>
  /** 最近一次操作的错误；null = 没错 */
  error: Ref<string | null>
  /** 正在跟主进程说话 */
  busy: Ref<boolean>
  /** 拉一次状态（进入页面 / 操作后） */
  load: () => Promise<void>
  /** 选一张（内置或导入的都行） */
  select: (ref: string) => Promise<void>
  /** 导入一张本地图（原生对话框由主进程弹） */
  importOne: () => Promise<void>
  /** 删掉一张导入的图（内置图位不让删，主进程会拒） */
  remove: (ref: string) => Promise<void>
}

/** 允许注入 api 便于自检（默认走真实 preload 桥） */
export function createBackgrounds(api: BackgroundApi = backgroundApi): BackgroundsView {
  const slots = ref<BackgroundSlot[]>([])
  const effective = ref<string>('none')
  const stored = ref<string | null>(null)
  const notice = ref<string | null>(null)
  const error = ref<string | null>(null)
  const busy = ref(false)

  function apply(state: BackgroundState): void {
    slots.value = state.slots
    effective.value = state.effective
    stored.value = state.stored
    notice.value = state.notice
  }

  /** 统一跑一次主进程调用：成功覆盖状态、失败留错误 */
  async function run(action: () => Promise<{ ok: true; state: BackgroundState } | { ok: false; error: string }>): Promise<void> {
    busy.value = true
    error.value = null
    try {
      const result = await action()
      if (result.ok) {
        apply(result.state)
      } else {
        error.value = result.error
      }
    } catch (err: unknown) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      busy.value = false
    }
  }

  return {
    slots,
    effective,
    stored,
    notice,
    error,
    busy,
    load: () => run(() => api.list()),
    select: (ref: string) => run(() => api.select(ref)),
    importOne: () => run(() => api.importOne()),
    remove: (ref: string) => run(() => api.remove(ref))
  }
}

/** 页面级单例（多个组件共用同一份状态，避免各拉各的） */
let shared: BackgroundsView | null = null

export function useBackgrounds(): BackgroundsView {
  if (!shared) shared = createBackgrounds()
  return shared
}

/** 测试用：重置单例 */
export function resetBackgroundsForTest(): void {
  shared = null
}

/** 响应式的"当前生效那张"（给预览区用；找不到就是 null → 界面画占位） */
export function effectiveSlot(view: BackgroundsView): BackgroundSlot | null {
  return view.slots.value.find((slot) => slot.ref === view.effective.value) ?? null
}

export type { BackgroundApi }
export { reactive }
