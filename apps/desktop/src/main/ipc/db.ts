/**
 * IPC · 数据层通道（P2-T02）
 *
 * 三条通道，全部语义化，全部只读：
 *   db:status           -> DbStatus          库状态（版本 / 表 / 行数 / 探针结论）
 *   db:list-characters  -> CharacterSummary[] 角色列表
 *   db:list-episodes    -> EpisodeSummary[]   剧集列表
 *
 * **没有任何一条通道接收 SQL、表名、文件路径或其它可变参数** ——
 * 渲染层能表达的东西只有「要哪份数据」，表达不了「怎么查」。
 * handler 只从 context 里拿主进程启动时建好的那个库句柄，渲染层递过来的参数一概不看。
 */
import { ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import type { CharacterSummary, DbStatus, EpisodeSummary } from '@shared/types'
import { listCharacters, listEpisodes, readDbStatus } from '@main/data'
import type { DbHandle } from '@main/data'

/** 数据层句柄在壳层里的持有形态：要么开好了，要么带着开库失败的原因。 */
export type DbContext = { ok: true; handle: DbHandle } | { ok: false; error: string }

function requireHandle(context: DbContext): DbHandle {
  if (context.ok) return context.handle
  throw new Error(`数据库未就绪，无法查询：${context.error}`)
}

/** 注册三条数据通道；返回反注册函数。 */
export function registerDataHandlers(context: DbContext): () => void {
  ipcMain.handle(IpcChannel.DbStatus, (): DbStatus => readDbStatus(requireHandle(context)))
  ipcMain.handle(IpcChannel.ListCharacters, (): CharacterSummary[] => listCharacters(requireHandle(context).db))
  ipcMain.handle(IpcChannel.ListEpisodes, (): EpisodeSummary[] => listEpisodes(requireHandle(context).db))

  return () => {
    ipcMain.removeHandler(IpcChannel.DbStatus)
    ipcMain.removeHandler(IpcChannel.ListCharacters)
    ipcMain.removeHandler(IpcChannel.ListEpisodes)
  }
}
