/**
 * IPC · 异常上报（第 7 周「辅助功能」）
 *
 * 只有一条通道：`diag:renderer-error`（send，不 invoke）。
 *
 * 为什么是 send 而不是 invoke：渲染层崩之前不该等一个往返 —— 报错这件事必须是"发出去就忘"，
 * 主进程收不到也不能反过来拖住界面。
 *
 * 为什么单独注册（不在 `ipc/index.ts` 的统一注册表里）：
 * 日志器由壳层在 `app.whenReady()` 里创建，比 `registerIpcHandlers()` 晚一步；
 * 把它塞进那个已经很长的参数表不如在这里显式挂一次，读起来更直白。
 */
import { ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import type { RendererErrorPayload } from '@shared/types'
import type { CrashLogger } from '@main/diagnostics/crash-log'

/** 单次会话最多记这么多条：渲染层要是死循环报错，日志不能跟着爆 */
const MAX_REPORTS = 50

export function registerDiagnosticsHandler(logger: CrashLogger): () => void {
  let reported = 0

  const onRendererError = (_event: unknown, input: unknown): void => {
    if (reported >= MAX_REPORTS) return
    reported += 1
    const payload = (input && typeof input === 'object' ? input : {}) as Partial<RendererErrorPayload>
    const message = typeof payload.message === 'string' ? payload.message.slice(0, 500) : '（渲染层报错，但没有消息）'
    const stack = typeof payload.stack === 'string' ? payload.stack.slice(0, 4000) : undefined
    const where = typeof payload.source === 'string' ? payload.source.slice(0, 300) : ''
    logger.write('renderer', where === '' ? message : `${message}（${where}）`, stack)
  }

  ipcMain.on(IpcChannel.DiagRendererError, onRendererError)
  return () => {
    ipcMain.removeListener(IpcChannel.DiagRendererError, onRendererError)
  }
}
