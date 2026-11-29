/**
 * AI 剧情分析批处理执行器（P3-T05）
 *
 * 一条一条串行跑（不并发）：限流、可取消、进度如实。
 *
 * 五条硬约束（对应任务书 forbidden）：
 *   1. **跑之前必须有人点确认** —— 确认在界面那一层，这里只负责"点了才开始"；
 *   2. 每条都带上下文（前后各两句），不发孤立单句；
 *   3. 失败**重试 2 次**，仍失败进失败清单，不假装成功；
 *   4. 中途取消立刻停手，已经写回的不回滚（断点续跑靠 analysis IS NULL 自然成立）；
 *   5. 结果写回 `lines.analysis`，并在界面标「AI 生成」（那是界面的事，这里只保证数据落点唯一）。
 *
 * 本文件不 import electron：`complete` / 数据访问都是注入的，单测喂假实现。
 */
import {
  ANALYSIS_RETRIES,
  buildAnalysisPrompt,
  sanitizeAnalysis,
  sliceContext
} from '@shared/lines-analysis'
import type { AnalysisProgress } from '@shared/lines-analysis'
import type { AnalysisTarget } from '@main/data/lines-analysis'

export interface AnalysisRunnerDeps {
  /** 取这一批要处理的目标（数量已在 SQL 层卡住） */
  listTargets: (limit: number) => AnalysisTarget[]
  /** 取一整集的台词文本（上下文从中切） */
  episodeTexts: (episodeId: number) => string[]
  /** 写回一条分析 */
  saveAnalysis: (lineId: number, analysis: string) => boolean
  /** 调一次模型（只回文本） */
  complete: (messages: Array<{ role: 'system' | 'user'; content: string }>) => Promise<
    { ok: true; text: string } | { ok: false; error: string }
  >
  /** 进度变化时回调（界面轮询之外的第二条路；也可只打日志） */
  onProgress?: (progress: AnalysisProgress) => void
  /** 重试前的等待（单测传 0） */
  retryDelayMs?: number
}

export interface AnalysisRunner {
  /** 开跑（同步返回初始进度，真正的活是异步的） */
  start: (limit: number) => AnalysisProgress
  /** 当前进度 */
  progress: () => AnalysisProgress
  /** 取消（下一句开始前停下） */
  cancel: () => void
  /** 单测/探针用：等到跑完再返回 */
  runToCompletion: () => Promise<AnalysisProgress>
}

function emptyProgress(): AnalysisProgress {
  return {
    running: false,
    total: 0,
    done: 0,
    failed: 0,
    current: null,
    failures: [],
    finished: false,
    canceled: false,
    summary: null
  }
}

export function createAnalysisRunner(deps: AnalysisRunnerDeps): AnalysisRunner {
  let state: AnalysisProgress = emptyProgress()
  let canceled = false
  let pending: Promise<AnalysisProgress> | null = null

  function emit(): void {
    try {
      deps.onProgress?.({ ...state, failures: [...state.failures] })
    } catch {
      // 回调出错不该影响跑批
    }
  }

  async function completeOnce(target: AnalysisTarget): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    const texts = deps.episodeTexts(target.episodeId)
    const index = texts.indexOf(target.text)
    const context = sliceContext(texts, index < 0 ? 0 : index)
    const prompt = buildAnalysisPrompt({
      before: context.before,
      target: context.target === '' ? target.text : context.target,
      after: context.after,
      characterName: target.characterName
    })
    return deps.complete([
      { role: 'system', content: prompt.system },
      { role: 'user', content: prompt.user }
    ])
  }

  async function run(): Promise<AnalysisProgress> {
    for (;;) {
      if (canceled) {
        state = { ...state, running: false, finished: true, canceled: true, current: null, summary: '已取消（已经分析过的都留着，下次接着跑）' }
        emit()
        return state
      }
      if (state.done + state.failed >= state.total || state.total === 0) break

      const targets = deps.listTargets(1)
      const target = targets[0]
      if (!target) break

      state = { ...state, current: target.text }
      emit()

      let lastError = '原因不明'
      let saved = false
      // 1 次正式 + 2 次重试
      for (let attempt = 0; attempt <= ANALYSIS_RETRIES; attempt += 1) {
        if (canceled) break
        const result = await completeOnce(target)
        if (result.ok) {
          const cleaned = sanitizeAnalysis(result.text)
          if (cleaned === null) {
            lastError = '返回的是空内容'
          } else {
            const written = deps.saveAnalysis(target.id, cleaned)
            if (written) {
              saved = true
              break
            }
            lastError = '这条台词不在了（可能被重新导入覆盖）'
            break
          }
        } else {
          lastError = result.error
        }
        if (attempt < ANALYSIS_RETRIES && (deps.retryDelayMs ?? 400) > 0) {
          await new Promise((resolve) => setTimeout(resolve, deps.retryDelayMs ?? 400))
        }
      }

      if (saved) {
        state = { ...state, done: state.done + 1, current: null }
      } else if (!canceled) {
        state = {
          ...state,
          failed: state.failed + 1,
          current: null,
          failures: [...state.failures, { lineId: target.id, text: target.text, reason: lastError }]
        }
      }
      emit()
    }

    state = {
      ...state,
      running: false,
      finished: true,
      current: null,
      summary:
        state.total === 0
          ? '没有需要分析的台词'
          : `跑完了：成功 ${state.done} 条，失败 ${state.failed} 条${state.failed > 0 ? '（失败清单在下面，可以直接重跑）' : ''}`
    }
    emit()
    return state
  }

  return {
    start(limit: number): AnalysisProgress {
      if (state.running) return { ...state, failures: [...state.failures] }
      canceled = false
      const targets = deps.listTargets(Math.max(1, Math.floor(limit)))
      state = {
        ...emptyProgress(),
        running: targets.length > 0,
        total: targets.length,
        finished: targets.length === 0,
        summary: targets.length === 0 ? '没有需要分析的台词' : null
      }
      emit()
      if (targets.length === 0) return state
      pending = run()
      return { ...state, failures: [...state.failures] }
    },

    progress(): AnalysisProgress {
      return { ...state, failures: [...state.failures] }
    },

    cancel(): void {
      canceled = true
    },

    async runToCompletion(): Promise<AnalysisProgress> {
      if (pending) await pending
      return { ...state, failures: [...state.failures] }
    }
  }
}
