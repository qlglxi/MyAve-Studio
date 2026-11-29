/**
 * IPC · 应用信息（P2-T01 建立，P2-T02 挪进本目录做统一注册）
 *
 * 这条通道不是业务功能，它的唯一目的就是证明「preload 白名单通道能通」。
 */
import { app, ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import type { AppInfo } from '@shared/types'

/** 通道名与 handler 一一对应；返回反注册函数，便于将来热重载 / 测试时摘掉。 */
export function registerAppInfoHandler(): () => void {
  ipcMain.handle(
    IpcChannel.AppInfo,
    (): AppInfo => ({
      name: app.getName(),
      version: app.getVersion(),
      electron: process.versions.electron,
      node: process.versions.node,
      isDev: !app.isPackaged
    })
  )
  return () => ipcMain.removeHandler(IpcChannel.AppInfo)
}
