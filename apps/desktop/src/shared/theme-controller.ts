/**
 * 主题状态机（P2-T05 的核心逻辑）· 跨进程共享给渲染层用
 *
 * 为什么放在 shared/ 而不是 renderer/：
 *   它是**纯逻辑**（不碰 DOM、不碰 electron、不碰 IPC —— 外部能力全部注入），
 *   放在这里就能被普通 node 的自检直接跑（`npm test`），
 *   也不会把 DOM 类型带进主进程侧的 tsconfig。
 *
 * 三条硬要求（都有自检盯着）：
 *   1. **慢启动不覆盖新选择**：bootstrap 还在路上时主人已经点了切换，就听主人的；
 *   2. **写入串行排队**：连点三下按顺序落盘三次（不是并发写、不会乱序），最后落的是最新值；
 *   3. **失败如实说**：写库失败就是 error 状态，界面照实显示，下次切换能自愈。
 */
import { DEFAULT_THEME, isThemeName, type ThemeName } from './theme'
import type { ThemeResult, ThemeShortcutStatus } from './types'

export { DEFAULT_THEME, isThemeName }
export type { ThemeName }

/** 保存状态：界面必须如实显示，不许"假装已保存" */
export type ThemePersistence = 'idle' | 'saving' | 'saved' | 'error'

export interface ThemeState {
  theme: ThemeName
  persistence: ThemePersistence
  /** 保存失败的原因（大白话），成功 / 未保存过是 null */
  error: string | null
  /** 快捷键能不能用；null = 还没问到 */
  shortcutAvailable: boolean | null
  /** 快捷键用不了时的原因（比如被别的软件占了） */
  shortcutError: string | null
}

export interface ThemeControllerApi {
  getTheme: () => Promise<ThemeResult>
  setTheme: (theme: ThemeName) => Promise<ThemeResult>
  getThemeShortcutStatus: () => Promise<ThemeShortcutStatus>
  /** 专用通知通道（主进程按下全局快捷键时回调）；返回退订函数 */
  onThemeToggle: (callback: () => void) => () => void
}

export interface ThemeControllerOptions {
  /** 第一帧先用这个（来自缓存镜像），随后被库里的真值纠正 */
  initialTheme: ThemeName
  api: ThemeControllerApi
  /** 把主题贴到 DOM 上（注入，便于自检） */
  apply: (theme: ThemeName) => void
  /** 状态变化回调（Vue 侧拿它更新响应式对象） */
  changed: (state: ThemeState) => void
  /** 主题变了要不要写缓存镜像（渲染层传 localStorage 写入；自检时可不传） */
  remember?: (theme: ThemeName) => void
}

export interface ThemeController {
  /** 启动时调一次：问库里存的哪一套 + 问快捷键状态 + 订阅快捷键通知 */
  bootstrap: () => Promise<void>
  set: (theme: ThemeName) => void
  toggle: () => void
  state: () => ThemeState
  dispose: () => void
}

export function createThemeController(options: ThemeControllerOptions): ThemeController {
  const { api, apply, changed, remember } = options

  let state: ThemeState = {
    theme: options.initialTheme,
    persistence: 'idle',
    error: null,
    shortcutAvailable: null,
    shortcutError: null
  }

  /** 主人是否自己做过选择（做了就不再被 bootstrap 的结果覆盖） */
  let userChosen = false
  let inFlight = false
  /** 写入进行中又来的新选择：**排队按顺序落盘**（乱序落盘会让"重启后是哪一套"不可预料） */
  const queue: ThemeName[] = []
  let unsubscribe: (() => void) | null = null
  let disposed = false

  function emit(): void {
    changed({ ...state })
  }

  function write(target: ThemeName): void {
    inFlight = true
    state.persistence = 'saving'
    state.error = null
    emit()

    void api
      .setTheme(target)
      .then((result) => {
        if (disposed) return
        inFlight = false
        if (!result.ok) {
          state.persistence = 'error'
          state.error = result.error
          // 失败后把排队的丢掉（否则会拿旧选择接着刷库），停在"未保存"让主人看得见
          queue.length = 0
          emit()
          return
        }
        if (queue.length > 0) {
          write(queue.shift() as ThemeName)
          return
        }
        state.persistence = 'saved'
        state.error = null
        emit()
      })
      .catch((err: unknown) => {
        if (disposed) return
        inFlight = false
        queue.length = 0
        state.persistence = 'error'
        state.error = err instanceof Error ? err.message : String(err)
        emit()
      })
  }

  const controller: ThemeController = {
    async bootstrap(): Promise<void> {
      const themeRequest = api
        .getTheme()
        .then((result) => {
          if (disposed || userChosen || !result.ok) return
          // 库里的才是真相源：纠正第一帧的缓存镜像
          state.theme = result.theme
          apply(result.theme)
          remember?.(result.theme)
          emit()
        })
        .catch(() => {
          // 读不到就按第一帧那套用，不打扰主人
        })

      const shortcutRequest = api
        .getThemeShortcutStatus()
        .then((status) => {
          if (disposed) return
          state.shortcutAvailable = status.available
          state.shortcutError = status.error ?? null
          emit()
        })
        .catch(() => {
          if (disposed) return
          state.shortcutAvailable = false
          state.shortcutError = '问不到快捷键状态'
          emit()
        })

      try {
        unsubscribe = api.onThemeToggle(() => controller.toggle())
      } catch {
        unsubscribe = null
      }

      await Promise.all([themeRequest, shortcutRequest])
    },

    set(theme: ThemeName): void {
      if (!isThemeName(theme)) return
      // 已经是这一套、也没有排队中的写入 → 不白写一次库
      if (theme === state.theme && !inFlight && queue.length === 0) return

      userChosen = true
      state.theme = theme
      apply(theme)
      remember?.(theme)
      emit()

      if (inFlight) {
        queue.push(theme)
        return
      }
      write(theme)
    },

    toggle(): void {
      controller.set(state.theme === 'mygo' ? 'mujica' : 'mygo')
    },

    state(): ThemeState {
      return { ...state }
    },

    dispose(): void {
      disposed = true
      if (unsubscribe) {
        unsubscribe()
        unsubscribe = null
      }
      queue.length = 0
    }
  }

  return controller
}
