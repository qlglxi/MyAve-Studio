/**
 * 剧情浏览的状态机（P3-T06 界面半）
 *
 * 四份概览一次取回（26 集 + 10 角色，数据量很小），切视图不重新查库；
 * 只有"展开某一集 / 某个角色"时才去分页拉那一页台词。
 *
 * 两条规矩：
 *   · **未标注**永远单独一组（数字来自 character_id IS NULL），绝不并进任何角色；
 *   · 写操作（集标题、名场面标记）成功后用主进程回的新概览整体覆盖本地镜像 ——
 *     不做"本地先改、再假设主进程也改了"。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { linesBrowseApi, type LinesBrowseApi } from '@renderer/theme/lines-browse-api'
import { labeledRatio, LANDMARK_MIN_IMPORTANCE } from '@shared/lines-browse'
import type { BrowseLine, LinesOverview, LinesPageRequest } from '@shared/lines-browse'
import type { LineSeries } from '@shared/lines'

/** 四种视图 */
export type BrowseMode = 'episode' | 'character' | 'landmark' | 'story'

/** 展开的是哪一组（集 或 角色 或 未标注） */
export type BrowseTarget =
  | { kind: 'episode'; series: LineSeries; episodeNo: number }
  | { kind: 'character'; characterId: number; name: string }
  | { kind: 'unlabeled' }

export interface LinesBrowseView {
  overview: Ref<LinesOverview | null>
  loading: Ref<boolean>
  error: Ref<string | null>
  notice: Ref<string | null>
  /** 当前视图 */
  mode: Ref<BrowseMode>
  /** 展开的分组；null = 没展开 */
  target: Ref<BrowseTarget | null>
  /** 展开分组里的台词 */
  page: Ref<BrowseLine[]>
  pageTotal: Ref<number>
  pageBusy: Ref<boolean>
  /** 标注覆盖率（0~1） */
  coverage: ComputedRef<number>
  load: () => Promise<void>
  setMode: (mode: BrowseMode) => void
  expand: (target: BrowseTarget) => Promise<void>
  collapse: () => void
  saveTitle: (series: LineSeries, episodeNo: number, title: string) => Promise<void>
  markLandmark: (lineId: number, importance: number) => Promise<void>
  /** 人工标注：把一条台词标给某个角色（null = 清回未标注） */
  assignCharacter: (lineId: number, characterId: number | null) => Promise<void>
}

/** 一次展开取多少条 */
const PAGE_SIZE = 50

/** 把「展开的分组」翻译成一次分页请求（expand 与 assign 后用同一份口径重读） */
function pageRequestFor(target: BrowseTarget): LinesPageRequest {
  return {
    series: target.kind === 'episode' ? target.series : null,
    episodeNo: target.kind === 'episode' ? target.episodeNo : null,
    characterId: target.kind === 'character' ? target.characterId : null,
    onlyUnlabeled: target.kind === 'unlabeled',
    limit: PAGE_SIZE,
    offset: 0
  }
}

/** 允许注入 api 便于自检 */
export function createLinesBrowse(api: LinesBrowseApi = linesBrowseApi): LinesBrowseView {
  const overview = ref<LinesOverview | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const notice = ref<string | null>(null)
  const mode = ref<BrowseMode>('episode')
  const target = ref<BrowseTarget | null>(null)
  const page = ref<BrowseLine[]>([])
  const pageTotal = ref(0)
  const pageBusy = ref(false)

  const coverage = computed(() => {
    const value = overview.value
    return value === null ? 0 : labeledRatio(value.totalLines, value.unlabeledCount)
  })

  function apply(next: LinesOverview): void {
    overview.value = next
  }

  return {
    overview,
    loading,
    error,
    notice,
    mode,
    target,
    page,
    pageTotal,
    pageBusy,
    coverage,

    async load(): Promise<void> {
      loading.value = true
      error.value = null
      try {
        const result = await api.overview()
        if (result.ok) apply(result.overview)
        else error.value = result.error
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      } finally {
        loading.value = false
      }
    },

    setMode: (next) => {
      mode.value = next
    },

    async expand(next): Promise<void> {
      target.value = next
      pageBusy.value = true
      error.value = null
      page.value = []
      pageTotal.value = 0
      try {
        const result = await api.listPage(pageRequestFor(next))
        if (result.ok) {
          page.value = result.items
          pageTotal.value = result.total
        } else {
          error.value = result.error
        }
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      } finally {
        pageBusy.value = false
      }
    },

    collapse: () => {
      target.value = null
      page.value = []
      pageTotal.value = 0
    },

    async saveTitle(series, episodeNo, title): Promise<void> {
      error.value = null
      notice.value = null
      try {
        const result = await api.setEpisodeTitle({ series, episodeNo, title })
        if (result.ok) {
          apply(result.overview)
          notice.value = `第 ${episodeNo} 集的标题已保存。`
        } else {
          error.value = result.error
        }
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      }
    },

    async assignCharacter(lineId, characterId): Promise<void> {
      error.value = null
      notice.value = null
      try {
        const result = await api.assignCharacter({ lineId, characterId })
        if (result.ok) {
          apply(result.overview)
          const name = characterId === null ? null : result.overview.characters.find((row) => row.id === characterId)?.name
          notice.value = characterId === null ? '已改回未标注。' : `已标给「${name ?? characterId}」。`
          // 标过一次之后，这一条就不在「未标注」组里了 —— 重读当前这一页，别让界面停在旧数据上
          const current = target.value
          if (current) {
            const reloaded = await api.listPage(pageRequestFor(current))
            if (reloaded.ok) {
              page.value = reloaded.items
              pageTotal.value = reloaded.total
            }
          }
        } else {
          error.value = result.error
        }
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      }
    },

    async markLandmark(lineId, importance): Promise<void> {
      error.value = null
      notice.value = null
      try {
        const result = await api.setLineImportance({ lineId, importance })
        if (result.ok) {
          apply(result.overview)
          notice.value =
            importance >= LANDMARK_MIN_IMPORTANCE
              ? '已标为名场面（可以在「名场面」视图里看到）。'
              : '已取消名场面标记。'
        } else {
          error.value = result.error
        }
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      }
    }
  }
}

let shared: LinesBrowseView | null = null

export function useLinesBrowse(): LinesBrowseView {
  if (!shared) shared = createLinesBrowse()
  return shared
}

export function resetLinesBrowseForTest(): void {
  shared = null
}
