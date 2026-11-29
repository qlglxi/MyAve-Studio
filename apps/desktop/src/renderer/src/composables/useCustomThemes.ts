/**
 * 自定义主题状态 + 生效逻辑（P2-T09 的界面半）
 *
 * 真相源是库里的两个键（`theme.custom.list` / `theme.custom.active`），本文件是它的响应式镜像。
 *
 * **怎么"生效"**：把方案里的颜色写进 `<html>` 的行内 style（`--myave-xxx: #rrggbb`）。
 * 为什么用行内样式而不是再来一份 `[data-theme]` 规则：
 *   · 行内样式的优先级天然高于 tokens.css 里的主题规则，不需要靠 `!important`；
 *   · 停用/切换时只要 `removeProperty` 就能干净还原，不留悬空规则。
 * 停用（activeId = null）时**必须把之前写过的变量逐个清掉** —— 只清当前方案里有的那几个还不够，
 * 因为主人可能先用了 A 方案（改了 5 个变量）再用 B 方案（改了 2 个）：那 3 个残留变量会一直盖着内置主题。
 * 所以本文件记住"上一次写进去过哪些变量"，切换时先全清再写新的。
 */
import { ref, type Ref } from 'vue'
import type { CustomTheme, CustomThemeState, CustomThemeToken } from '@shared/custom-theme'
import { customThemeApi, type CustomThemeApi } from '@renderer/theme/custom-theme-api'

export interface CustomThemesView {
  /** 已保存的方案（最新的在前） */
  list: Ref<CustomTheme[]>
  /** 当前生效的方案 id；null = 用的是内置主题 */
  activeId: Ref<string | null>
  /** 需要解释一句的话（如"有 1 条读不出来"） */
  notice: Ref<string | null>
  /** 最近一次操作的错误；null = 没错 */
  error: Ref<string | null>
  /** 正在跟主进程说话 */
  busy: Ref<boolean>
  /** 当前生效的那套方案（找不到就是 null） */
  active: () => CustomTheme | null
  /** 拉一次状态，并把生效方案的颜色写到 <html> 上 */
  load: () => Promise<void>
  /** 存一套（不传 id = 新建；传 id = 覆盖），存完自动生效 */
  save: (name: string, tokens: Partial<Record<CustomThemeToken, string>>, id?: string) => Promise<void>
  /** 删一套；如果删的是正在用的那套，颜色会跟着还原成内置主题 */
  remove: (id: string) => Promise<void>
  /** 选用某一套；传 null 回到内置主题 */
  apply: (id: string | null) => Promise<void>
}

/** 上一次写进 `<html>` 的变量名（用于切换/停用时逐个清干净） */
let appliedVars: string[] = []

/** 把一套方案写到 `<html>` 的 style 上；传 null = 清掉之前写过的所有变量。 */
export function applyCustomTokens(vars: Record<string, string> | null): void {
  const root = document.documentElement
  for (const token of appliedVars) root.style.removeProperty(token)
  appliedVars = []
  if (!vars) return
  for (const [token, value] of Object.entries(vars)) {
    root.style.setProperty(token, value)
    appliedVars.push(token)
  }
}

/** 允许注入 api 便于自检（默认走真实 preload 桥） */
export function createCustomThemes(api: CustomThemeApi = customThemeApi): CustomThemesView {
  const list = ref<CustomTheme[]>([])
  const activeId = ref<string | null>(null)
  const notice = ref<string | null>(null)
  const error = ref<string | null>(null)
  const busy = ref(false)

  function active(): CustomTheme | null {
    return list.value.find((item) => item.id === activeId.value) ?? null
  }

  function apply(state: CustomThemeState): void {
    list.value = state.list
    activeId.value = state.activeId
    notice.value = state.notice
    const current = state.list.find((item) => item.id === state.activeId)
    // 生效与"镜像"同步更新：库说什么，就把什么写到 <html> 上
    if (current) {
      const vars: Record<string, string> = {}
      for (const token of Object.keys(current.tokens) as CustomThemeToken[]) {
        const color = current.tokens[token]
        if (color !== undefined) vars[token] = color
      }
      applyCustomTokens(vars)
    } else {
      applyCustomTokens(null)
    }
  }

  async function run(action: () => Promise<{ ok: true; state: CustomThemeState } | { ok: false; error: string }>): Promise<void> {
    busy.value = true
    error.value = null
    try {
      const result = await action()
      if (result.ok) apply(result.state)
      else error.value = result.error
    } catch (err: unknown) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      busy.value = false
    }
  }

  return {
    list,
    activeId,
    notice,
    error,
    busy,
    active,
    load: () => run(() => api.list()),
    save: (name: string, tokens: Partial<Record<CustomThemeToken, string>>, id?: string) =>
      run(() => api.save(id === undefined ? { name, tokens: tokens as Record<string, string> } : { id, name, tokens: tokens as Record<string, string> })),
    remove: (id: string) => run(() => api.remove(id)),
    apply: (id: string | null) => run(() => api.apply(id === null ? 'none' : id))
  }
}

/** 页面级单例（多个组件共用同一份状态） */
let shared: CustomThemesView | null = null

export function useCustomThemes(): CustomThemesView {
  if (!shared) shared = createCustomThemes()
  return shared
}

/** 测试用：重置单例 */
export function resetCustomThemesForTest(): void {
  shared = null
}
