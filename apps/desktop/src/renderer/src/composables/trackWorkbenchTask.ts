import type { WorkbenchHistoryResult, WorkbenchImage } from '@shared/workbench'
import type { MyaveApi } from '@shared/types'

export interface WorkbenchTask {
  promptId: string
  workflowName: string
  submittedAt: string
  history: WorkbenchHistoryResult | null
  images: WorkbenchImage[]
  loadingImages: boolean
  notice: string | null
  error: string | null
}

/** One polling chain per submitted prompt. Only the owning task receives its results. */
export function trackWorkbenchTask(
  task: WorkbenchTask,
  api: Pick<MyaveApi, 'workbenchHistory' | 'workbenchFetchOutputs'>,
  intervalMs = 2000
): () => void {
  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = Date.now() + 5 * 60_000

  async function poll(): Promise<void> {
    try {
      const result = await api.workbenchHistory({ promptId: task.promptId })
      if (cancelled) return
      if (!result.ok) {
        task.error = result.error
        return
      }
      task.history = result.result
      if (result.result.status === 'pending') {
        if (Date.now() >= deadline) task.error = '等待超过五分钟，已停止查询。'
        else timer = setTimeout(() => { void poll() }, intervalMs)
        return
      }
      if (result.result.status !== 'completed') return
      task.loadingImages = true
      const output = await api.workbenchFetchOutputs({ promptId: task.promptId })
      if (cancelled) return
      if (output.ok) {
        task.images = output.result.images
        task.notice = output.result.notice
      } else task.notice = output.error
    } catch (err: unknown) {
      if (!cancelled) task.error = err instanceof Error ? err.message : String(err)
    } finally {
      task.loadingImages = false
    }
  }

  void poll()
  return () => {
    cancelled = true
    clearTimeout(timer)
  }
}
