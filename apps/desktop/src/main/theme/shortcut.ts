/**
 * 全局快捷键（P2-T05 step 2：Ctrl+Shift+T 任意页面都生效）
 *
 * 为什么用 **globalShortcut**（系统级）而不是渲染层的 keydown：
 *   任务书写的是"注册全局快捷键"，说明书里主人期望的是"不管我在哪一页按都换主题"。
 *   渲染层 keydown 只在窗口聚焦时生效，不够。
 *
 * 代价与对策：系统级快捷键会被**别的软件抢**（注册失败是正常现象，不是 bug）。
 * 所以这里如实回报可用性：抢不到就告诉界面"快捷键被占了"，
 * 渲染层据此补一个"窗口内 keydown"的兜底（两条同时生效会一下切两次，所以只补一条）。
 */
import { globalShortcut } from 'electron'

export interface ShortcutRegistration {
  /** 注册成功没有 */
  available: boolean
  /** 失败原因（大白话，给界面显示） */
  error?: string
  /** 撤销注册（退出时一定要调，否则快捷键会留在系统里） */
  dispose: () => void
}

export interface RegisterShortcutOptions {
  accelerator: string
  onTrigger: () => void
  /** 注入便于自检；默认用 Electron 的 globalShortcut */
  impl?: {
    register: (accelerator: string, callback: () => void) => boolean
    unregister: (accelerator: string) => void
    isRegistered: (accelerator: string) => boolean
  }
}

/**
 * 注册一个全局快捷键。**不抛错**：抢不到就返回 available:false + 原因，
 * 让界面能显示"被占了"，而不是让应用起不来。
 */
export function registerGlobalShortcut(options: RegisterShortcutOptions): ShortcutRegistration {
  const impl = options.impl ?? globalShortcut
  const { accelerator, onTrigger } = options

  let registered = false
  try {
    registered = impl.register(accelerator, onTrigger)
  } catch (err: unknown) {
    return {
      available: false,
      error: `注册快捷键失败：${err instanceof Error ? err.message : String(err)}`,
      dispose: () => undefined
    }
  }

  if (!registered) {
    return {
      available: false,
      error: `快捷键 ${accelerator} 被别的软件占用了，窗口里按仍然有效`,
      dispose: () => undefined
    }
  }

  return {
    available: true,
    dispose: () => {
      try {
        impl.unregister(accelerator)
      } catch {
        // 退出路径上的异常不再往上抛（会盖住真正的退出原因）
      }
    }
  }
}
