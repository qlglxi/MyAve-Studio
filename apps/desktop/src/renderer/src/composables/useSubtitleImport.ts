/**
 * 字幕导入的界面状态机（P3-T01 界面半）
 *
 * 两步：
 *   1. `pick()`    —— 打开选择器 → 主进程解析 → 回一份**统计**（不写库）。
 *      界面在这里把"哪些样式被丢了、丢了多少条"摊给主人核对（任务书 step 3 的硬要求）。
 *   2. `confirm()` —— 拿着预读时发的 token 让主进程入库，回一份入库报告。
 *
 * 三条规矩：
 *   · 界面从头到尾**看不到文件路径**（主进程只回文件名），也递不回路径；
 *   · 预读里有任何一份"认不出季/集"，就**不许点确认**（宁可让主人改名，也不乱塞）；
 *   · 取消选择不算错误（不弹红字），只有真的读不出来才报错。
 */
import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { linesApi, type LinesApi } from '@renderer/theme/lines-api'
import type { SubtitleImportReport, SubtitlePreview } from '@shared/subtitles'

export interface SubtitleImportView {
  /** 预读结果；null = 还没选过文件 */
  preview: Ref<SubtitlePreview | null>
  /** 入库报告；null = 还没确认过 */
  report: Ref<SubtitleImportReport | null>
  /** 错误（红字）；null = 没错 */
  error: Ref<string | null>
  /** 中性提示（比如"已取消选择"） */
  notice: Ref<string | null>
  /** 正在忙（读文件 / 写库） */
  busy: Ref<boolean>
  /** 能不能点确认：有 token + 至少一条可导 */
  canImport: ComputedRef<boolean>
  /** 第一步：选文件并预读 */
  pick: () => Promise<void>
  /** 第二步：确认入库 */
  confirm: () => Promise<void>
  /** 清掉预读与报告（换一批文件 / 重新开始时用） */
  reset: () => void
}

/** 允许注入 api 便于自检（默认走真实 preload 桥） */
export function createSubtitleImport(api: LinesApi = linesApi): SubtitleImportView {
  const preview = ref<SubtitlePreview | null>(null)
  const report = ref<SubtitleImportReport | null>(null)
  const error = ref<string | null>(null)
  const notice = ref<string | null>(null)
  const busy = ref(false)

  const canImport = computed(() => {
    const value = preview.value
    return value !== null && value.token !== '' && value.totalCues > 0 && !busy.value
  })

  function reset(): void {
    preview.value = null
    report.value = null
    error.value = null
    notice.value = null
  }

  return {
    preview,
    report,
    error,
    notice,
    busy,
    canImport,
    reset,

    async pick(): Promise<void> {
      busy.value = true
      error.value = null
      notice.value = null
      report.value = null
      try {
        const result = await api.pickSubtitles()
        if (result.ok) {
          preview.value = result.preview
          if (result.preview.totalCues === 0) {
            // 读到了，但一条都导不了：这是"看得见的失败"，用提示条说清楚，不弹红字
            notice.value = result.preview.warnings.join('；') || '这批文件里没有一条能导入的台词'
          }
        } else if (result.error.includes('已取消') || result.error.includes('没有选择')) {
          preview.value = null
          notice.value = '这次没有选文件。'
        } else {
          error.value = result.error
        }
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      } finally {
        busy.value = false
      }
    },

    async confirm(): Promise<void> {
      const current = preview.value
      if (!current || current.token === '') {
        error.value = '先选一次字幕文件，再确认导入'
        return
      }
      busy.value = true
      error.value = null
      try {
        const result = await api.importSubtitles(current.token)
        if (result.ok) {
          report.value = result.report
          // 已经入库了，预读作废（避免同一批被点两次）
          preview.value = null
        } else {
          error.value = result.error
        }
      } catch (err: unknown) {
        error.value = err instanceof Error ? err.message : String(err)
      } finally {
        busy.value = false
      }
    }
  }
}

/** 页面级单例（同一页里多处用到时共享一份状态） */
let shared: SubtitleImportView | null = null

export function useSubtitleImport(): SubtitleImportView {
  if (!shared) shared = createSubtitleImport()
  return shared
}

/** 测试用：重置单例 */
export function resetSubtitleImportForTest(): void {
  shared = null
}
