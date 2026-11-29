/**
 * IPC · 自定义主题通道（P2-T09）
 *
 * 四条 invoke：
 *   theme:custom-list   -> CustomThemeResult   列出已保存方案 + 当前生效的那套
 *   theme:custom-save   -> CustomThemeResult   存一套（新建或覆盖；名字 + 颜色，逐项过白名单）
 *   theme:custom-delete -> CustomThemeResult   删一套（只认自定义方案 id，内置两套删不了）
 *   theme:custom-apply  -> CustomThemeResult   选用 / 停用（传 none 就是回到内置主题）
 *
 * 边界：渲染层说不出键名、说不出 SQL；颜色值也必须过 shared/custom-theme.ts 的白名单
 * （它们最终会写进 `<html>` 的 style，绝不能由渲染层随便塞字符串进来 —— 那就是样式注入）。
 */
import { ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import type { CustomThemeResult, CustomThemeState } from '@shared/types'
import { deleteCustomTheme, readCustomThemes, saveCustomTheme, setActiveCustomTheme } from '@main/data'
import type { DbContext } from './db'

/** 把任意异常收成"给人看的、不含内部细节"的一句话。 */
function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.length > 200 ? message.slice(0, 200) : message
}

function requireDb(context: DbContext) {
  if (!context.ok) throw new Error(`数据库未就绪，自定义主题不可用：${context.error}`)
  return context.handle.db
}

export function registerCustomThemeHandlers(context: DbContext): () => void {
  const ok = (state: CustomThemeState): CustomThemeResult => ({ ok: true, state })

  ipcMain.handle(IpcChannel.CustomThemeList, (): CustomThemeResult => {
    try {
      return ok(readCustomThemes(requireDb(context)))
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.CustomThemeSave, (_event, payload: unknown): CustomThemeResult => {
    try {
      const input =
        payload && typeof payload === 'object'
          ? (payload as { id?: unknown; name: unknown; tokens: unknown })
          : { name: null, tokens: null }
      return ok(saveCustomTheme(requireDb(context), { id: input.id, name: input.name, tokens: input.tokens }))
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.CustomThemeDelete, (_event, id: unknown): CustomThemeResult => {
    try {
      return ok(deleteCustomTheme(requireDb(context), id))
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.CustomThemeApply, (_event, id: unknown): CustomThemeResult => {
    try {
      return ok(setActiveCustomTheme(requireDb(context), id))
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.CustomThemeList)
    ipcMain.removeHandler(IpcChannel.CustomThemeSave)
    ipcMain.removeHandler(IpcChannel.CustomThemeDelete)
    ipcMain.removeHandler(IpcChannel.CustomThemeApply)
  }
}
