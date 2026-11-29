/**
 * 桌宠四态状态机（DP-03）
 *
 * 四态：idle / working / error / success（**只有这四种**，与桌宠说明书一致）。
 *
 * 三条红线（任务书 forbidden + 说明书）：
 *   1. **不许伪造进度**：进度只能来自真实任务事件；刚排队还没收到进度时 progress 必须是 null，
 *      不许先画一个 0% 让人以为在动。
 *   2. **无任务时状态恒为 idle**：没有任务却收到进度/完成事件 → 一律忽略，不许凭空变成 working。
 *   3. **不串台**：只认当前任务的事件；别的任务（或过期任务）的事件一律忽略。
 *
 * 本文件是**纯逻辑**（不 import electron、不碰窗口），所以能在普通 node 里自检；
 * 壳层负责把真实的 ComfyUI 事件喂进来、把快照推给桌宠窗口。
 */
import { PET_STATE_LINES, type PetStateLineKey } from './lines'

/** 桌宠四态 */
export type PetState = 'idle' | 'working' | 'error' | 'success'

/** 真实任务事件（由壳层从 ComfyUI 客户端翻译过来；本层不自己造事件） */
export type PetTaskEvent =
  | { kind: 'queued'; taskId: string }
  | { kind: 'started'; taskId: string }
  | { kind: 'progress'; taskId: string; value: number; max: number }
  | { kind: 'completed'; taskId: string }
  | { kind: 'failed'; taskId: string; detail: string }

export interface PetStateSnapshot {
  state: PetState
  /** 当前任务号；idle 且无任务时为 null */
  taskId: string | null
  /** 真实进度；null = 还没收到过真实进度（**不是 0%**） */
  progress: { value: number; max: number } | null
  /** 失败原因等补充说明（只可能是任务事件给的内容，不编） */
  detail: string | null
  /** 角色口吻的一句话（气泡用） */
  line: string
  /** 进入当前状态的时间戳（毫秒） */
  since: number
}

export interface PetStateMachineOptions {
  now?: () => number
  /**
   * success / error 展示多久后自动收回 idle（毫秒）。
   * 默认 4000；传 0 表示不自动收回。
   */
  settleMs?: number
  /** 覆盖默认台词（审美类文案，主人可改） */
  lines?: Partial<Record<PetState, string>>
  /** 只在**状态真的变化**时回调（进度更新不触发） */
  onChange?: (snapshot: PetStateSnapshot) => void
}

export interface PetStateMachine {
  apply: (event: PetTaskEvent) => PetStateSnapshot
  snapshot: () => PetStateSnapshot
  /** 把到期的 success / error 收回 idle；由壳层定时器调用（测试直接调） */
  tick: () => PetStateSnapshot
  dispose: () => void
}

/** 进度值是否可信（NaN / Infinity / 负数 / max<=0 一律不可信） */
function isUsableProgress(value: number, max: number): boolean {
  return (
    Number.isFinite(value) &&
    Number.isFinite(max) &&
    max > 0 &&
    value >= 0 &&
    value <= max
  )
}

export function createPetStateMachine(options: PetStateMachineOptions = {}): PetStateMachine {
  const now = options.now ?? (() => Date.now())
  const settleMs = options.settleMs ?? 4000
  const lines: Record<PetState, string> = { ...PET_STATE_LINES, ...(options.lines ?? {}) }

  let taskId: string | null = null
  let state: PetState = 'idle'
  let progress: { value: number; max: number } | null = null
  let detail: string | null = null
  let since = now()
  let disposed = false
  /** 连续两次快照的比较键：只有它变了才回调（进度更新不该打扰界面） */
  let lastKey = 'idle|-|'

  function lineFor(next: PetState, why: string | null): string {
    if (next === 'error' && why) return `${lines.error}（${why}）`
    return lines[next]
  }

  function snapshot(): PetStateSnapshot {
    return { state, taskId, progress, detail, line: lineFor(state, detail), since }
  }

  function emit(): PetStateSnapshot {
    const snap = snapshot()
    const key = `${snap.state}|${snap.taskId ?? '-'}|${snap.detail ?? ''}`
    if (key !== lastKey) {
      lastKey = key
      if (!disposed) options.onChange?.(snap)
    }
    return snap
  }

  function moveTo(next: PetState, why: string | null): PetStateSnapshot {
    if (state !== next) since = now()
    state = next
    detail = why
    return emit()
  }

  return {
    apply(event: PetTaskEvent): PetStateSnapshot {
      if (disposed) return snapshot()

      switch (event.kind) {
        case 'queued':
        case 'started': {
          // 新任务接手：进度清空（不许继承上一个任务的进度条）
          if (taskId !== event.taskId) {
            taskId = event.taskId
            progress = null
          }
          return moveTo('working', null)
        }

        case 'progress': {
          // 没有当前任务 → 忽略（红线 2）
          if (taskId === null || event.taskId !== taskId) return snapshot()
          // 非法进度 → 忽略（红线 1）
          if (!isUsableProgress(event.value, event.max)) return snapshot()
          progress = { value: event.value, max: event.max }
          return emit()
        }

        case 'completed': {
          if (taskId === null || event.taskId !== taskId) return snapshot()
          progress = null
          return moveTo('success', null)
        }

        case 'failed': {
          if (taskId === null || event.taskId !== taskId) return snapshot()
          progress = null
          return moveTo('error', event.detail)
        }

        default:
          return snapshot()
      }
    },

    snapshot,

    tick(): PetStateSnapshot {
      if (disposed) return snapshot()
      if (settleMs > 0 && (state === 'success' || state === 'error') && now() - since >= settleMs) {
        taskId = null
        progress = null
        return moveTo('idle', null)
      }
      return snapshot()
    },

    dispose(): void {
      disposed = true
    }
  }
}

export type { PetStateLineKey }
