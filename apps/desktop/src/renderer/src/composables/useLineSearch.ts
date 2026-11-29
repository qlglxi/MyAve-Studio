/**
 * 台词检索的界面状态机（P3-T02 界面半）
 *
 * 这一层只做四件事：记住主人正在输入的条件、发请求、把结果 / 错误 / 警告摊给界面、算翻页边界。
 * 检索规则（FTS5、中文短词降级 LIKE、命中区间）一行都不在这 —— 那在 main/data/lines.ts。
 *
 * 为什么翻页要用「上一次真正搜过的条件」而不是输入框里的当前值：
 *   主人可能搜完之后改了筛选框却没再点搜索。这时点「下一页」应该继续翻**上一次的结果**，
 *   否则页码和内容会对不上（明明第 2 页却换成了另一组条件）。
 *
 * 为什么每次请求都带一个序号：
 *   连点搜索 / 快速翻页时，旧请求可能后回来。序号比大小，晚到的旧结果直接丢掉，
 *   不让它盖掉新结果（界面显示的东西必须是最后一次请求的答案）。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import type { CharacterSummary } from '@shared/types'
import type { LineSearchPayload, LineSearchRequest, LineSeries } from '@shared/lines'
import { linesApi, type LinesApi } from '@renderer/theme/lines-api'

/** 每页条数：与数据层默认值一致（20） */
export const LINE_PAGE_SIZE = 20

/** 界面上的三个筛选；「不限」用 null 表示 */
export interface LineSearchFilters {
  series: LineSeries | null
  episodeNo: number | null
  characterId: number | null
}

/**
 * 状态机：
 *   idle      = 还没搜过（或刚清空）
 *   searching = 正在查（界面只能显示"正在查"，不许假装已有结果）
 *   ready     = 查完了；结果可能是 0 条（那也是"查完了"，不是"还在加载"）
 *   error     = 没查成（条件不合法 / 主进程报错 / preload 没通），原因在 error 里
 */
export type LineSearchStatus = 'idle' | 'searching' | 'ready' | 'error'

export interface LineSearchView {
  /** 搜索框里的词（界面直接 v-model 这个 ref） */
  query: Ref<string>
  /** 当前生效的筛选（由 search(filters) 写入，翻页沿用） */
  filters: Ref<LineSearchFilters>
  status: Ref<LineSearchStatus>
  /** status === 'searching' 的语法糖，按钮禁用与"正在查"文案都用它 */
  loading: ComputedRef<boolean>
  /** 最近一次成功的结果；没查成 / 还没查时为 null */
  result: Ref<LineSearchPayload | null>
  /** 最近一次失败的原因；成功或重置时清空 */
  error: Ref<string | null>
  /** 上一次真正执行的条件（翻页拿它，不用输入框里可能改了一半的值） */
  lastRequest: Ref<LineSearchRequest | null>
  /** 数据层给的降级 / 回退原因原文；null = 没有 */
  warning: ComputedRef<string | null>
  /** 0 起的页码（界面显示时 +1） */
  page: Ref<number>
  /** 还有没有上一页 / 下一页（按钮置灰用） */
  hasPrev: ComputedRef<boolean>
  hasNext: ComputedRef<boolean>
  /** 角色下拉的数据（走既有的 listCharacters 白名单方法，不是新通道） */
  characters: Ref<CharacterSummary[]>
  /** 角色列表读失败时的原因（页面要如实说"角色筛选只有全部"，不许假装有选项） */
  charactersError: Ref<string | null>
  /** 读一次角色列表（进页面时调一次即可） */
  loadCharacters: () => Promise<void>
  /** 从第一页开始搜；可带一份新的筛选条件 */
  search: (nextFilters?: LineSearchFilters) => Promise<void>
  /** 下一页（用上次的条件继续翻） */
  nextPage: () => Promise<void>
  /** 上一页 */
  prevPage: () => Promise<void>
  /** 清空词、筛选、结果与错误，回到"还没搜"的状态 */
  reset: () => void
}

/** 默认的角色列表来源：preload 里既有的零参数白名单方法 */
async function defaultListCharacters(): Promise<CharacterSummary[]> {
  if (!window.myave) throw new Error('应用接口没准备好（preload 未加载）')
  return window.myave.listCharacters()
}

/** 允许注入 api 便于自检（默认走真实 preload 桥） */
export function createLineSearch(
  api: LinesApi = linesApi,
  listCharacters: () => Promise<CharacterSummary[]> = defaultListCharacters
): LineSearchView {
  const query = ref('')
  const filters = ref<LineSearchFilters>({ series: null, episodeNo: null, characterId: null })
  const status = ref<LineSearchStatus>('idle')
  const result = ref<LineSearchPayload | null>(null)
  const error = ref<string | null>(null)
  const lastRequest = ref<LineSearchRequest | null>(null)
  const page = ref(0)
  const characters = ref<CharacterSummary[]>([])
  const charactersError = ref<string | null>(null)

  /** 请求序号：只认最后一次请求的答案 */
  let ticket = 0

  const loading = computed(() => status.value === 'searching')
  const warning = computed(() => result.value?.warning ?? null)

  const hasPrev = computed(() => page.value > 0)
  const hasNext = computed(() => {
    const payload = result.value
    if (!payload || payload.items.length === 0) return false
    // totalCapped 时 total 只是"至少 N 条"，不能用它判断结尾；
    // 这一页装满了就认为还有下一页（下一页真没东西时界面会如实说"这一页没有更多了"）
    if (payload.totalCapped) return payload.items.length >= LINE_PAGE_SIZE
    return page.value * LINE_PAGE_SIZE + payload.items.length < payload.total
  })

  /** 真正发一次请求（search / nextPage / prevPage 共用） */
  async function run(request: LineSearchRequest): Promise<void> {
    const current = ++ticket
    status.value = 'searching'
    error.value = null
    // 清掉上一次结果：查的过程中不许把旧结果冒充成这一次的
    result.value = null

    try {
      const response = await api.search(request)
      if (current !== ticket) return // 已有更新的请求，旧答案作废
      if (!response.ok) {
        status.value = 'error'
        error.value = response.error
        return
      }
      result.value = response.result
      lastRequest.value = request
      status.value = 'ready'
    } catch (err: unknown) {
      if (current !== ticket) return
      status.value = 'error'
      error.value = err instanceof Error ? err.message : String(err)
    }
  }

  async function search(nextFilters?: LineSearchFilters): Promise<void> {
    if (nextFilters) filters.value = { ...nextFilters }

    const text = query.value.trim()
    if (text === '') {
      ticket += 1
      result.value = null
      lastRequest.value = null
      page.value = 0
      status.value = 'error'
      error.value = '还没输入要搜的词 —— 先在搜索框里打几个字，再按回车或点「搜索」。'
      return
    }

    page.value = 0
    await run({
      query: text,
      series: filters.value.series,
      episodeNo: filters.value.episodeNo,
      characterId: filters.value.characterId,
      limit: LINE_PAGE_SIZE,
      offset: 0
    })
  }

  async function nextPage(): Promise<void> {
    const base = lastRequest.value
    if (!base || loading.value || !hasNext.value) return
    page.value += 1
    await run({ ...base, offset: page.value * LINE_PAGE_SIZE })
  }

  async function prevPage(): Promise<void> {
    const base = lastRequest.value
    if (!base || loading.value || !hasPrev.value) return
    page.value -= 1
    await run({ ...base, offset: page.value * LINE_PAGE_SIZE })
  }

  function reset(): void {
    ticket += 1
    query.value = ''
    filters.value = { series: null, episodeNo: null, characterId: null }
    status.value = 'idle'
    result.value = null
    error.value = null
    lastRequest.value = null
    page.value = 0
  }

  async function loadCharacters(): Promise<void> {
    charactersError.value = null
    try {
      characters.value = await listCharacters()
    } catch (err: unknown) {
      characters.value = []
      charactersError.value = err instanceof Error ? err.message : String(err)
    }
  }

  return {
    query,
    filters,
    status,
    loading,
    result,
    error,
    lastRequest,
    warning,
    page,
    hasPrev,
    hasNext,
    characters,
    charactersError,
    loadCharacters,
    search,
    nextPage,
    prevPage,
    reset
  }
}

/** 页面级单例（同一页面里多个组件共用一份状态） */
let shared: LineSearchView | null = null

export function useLineSearch(): LineSearchView {
  if (!shared) shared = createLineSearch()
  return shared
}
