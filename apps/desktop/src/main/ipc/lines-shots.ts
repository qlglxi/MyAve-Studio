/**
 * IPC · 画面预览通道（P3-T03）
 *
 * 三条 invoke，全部语义化：
 *   lines:shot-state   -> LineShotResult<LineShotState>   现在能不能看图（目录在不在 / 有没有帧）
 *   lines:pick-shot-dir-> LineShotResult<LineShotState>   主进程自己弹**目录**选择框，渲染层递不了路径
 *   lines:shot-frames  -> LineShotResult<LineShotFrames>  取某条台词的主帧 + 前后各 2 张
 *
 * 为什么选目录也不收参数：
 *   和字幕导入同一个理由 —— 渲染层一旦能递路径，就等于拿到"让主进程读任意目录"的能力。
 *   所以反过来：主进程自己弹对话框，只把对话框返回的那一个目录写进 settings。
 *
 * 缓存：同一 lineId 的结果 5 分钟内复用（`cached: true`），换目录时清空。
 * 越界 / 缺图 / 没配目录都不是异常：照常回 ok，由 `notice` 与每帧的 `missing` 说明，
 * 界面画提示而不是崩（任务书 forbidden：不要让越界时间导致崩溃）。
 */
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import { SHOT_NEIGHBOR_RADIUS } from '@shared/lines-shot'
import type { LineShotFrames, LineShotResult, LineShotState } from '@shared/lines-shot'
import { assembleFrames } from '@main/lines/frames'
import { createFramesCache } from '@main/lines/frames-cache'
import type { ShotService } from '@main/lines/shots'
import { getLineNeighbors, readShotsSetting, writeShotsSetting } from '@main/data'
import type { DbContext } from './db'

/** 把异常收成"给人看的、不含内部细节"的一句话（与其它通道一个规矩） */
function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.length > 240 ? message.slice(0, 240) : message
}

/** 弹"选文件夹"对话框；取消返回 null。自检可用环境变量顶替（主进程自己的变量，渲染层碰不到）。 */
async function pickDirectory(): Promise<string | null> {
  const override = (process.env.MYAVE_SHOTS_DIR_PICK ?? '').trim()
  if (override !== '') return override

  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const options = {
    title: '选帧图目录（mygo 的 out 目录，里面有 shots 子目录）',
    buttonLabel: '用这个目录',
    properties: ['openDirectory'] as Array<'openDirectory'>
  }
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
}

/**
 * 注册画面通道；返回反注册函数。
 * `getService` 用取值函数：服务由壳层在库开好之后才建，IPC 注册可以先完成。
 */
export function registerShotHandlers(context: DbContext, getService: () => ShotService | null): () => void {
  const cache = createFramesCache<LineShotFrames>()

  ipcMain.handle(IpcChannel.LinesShotState, (): LineShotResult<LineShotState> => {
    try {
      const service = getService()
      if (!service) return { ok: false, error: '画面预览还没就绪（库没打开）' }
      return { ok: true, value: service.state() }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.LinesPickShotDir, async (): Promise<LineShotResult<LineShotState>> => {
    try {
      const service = getService()
      if (!service) return { ok: false, error: '画面预览还没就绪（库没打开）' }
      const directory = await pickDirectory()
      if (directory === null) return { ok: false, error: '没有选择目录（已取消）' }
      if (!context.ok) return { ok: false, error: `记不住这个目录：数据库没打开（${context.error}）` }

      writeShotsSetting(context.handle.db, directory)
      service.invalidate()
      cache.clear()
      return { ok: true, value: service.state() }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.LinesShotFrames, (_event, lineId: unknown): LineShotResult<LineShotFrames> => {
    try {
      const service = getService()
      if (!service) return { ok: false, error: '画面预览还没就绪（库没打开）' }
      if (!context.ok) return { ok: false, error: `现在看不了画面：数据库没打开（${context.error}）` }
      if (typeof lineId !== 'number' || !Number.isSafeInteger(lineId) || lineId < 1) {
        return { ok: false, error: '台词编号不对（应该是正整数）。重新点一下那条台词。' }
      }

      const started = Date.now()
      const hit = cache.get(lineId)
      if (hit) return { ok: true, value: { ...hit.value, cached: true, elapsedMs: 0 } }

      const neighbors = getLineNeighbors(context.handle.db, lineId, SHOT_NEIGHBOR_RADIUS)
      const assembled = assembleFrames({
        main: neighbors.main,
        prev: neighbors.prev,
        next: neighbors.next,
        resolve: (shot) => service.resolve(shot)
      })

      const payload: LineShotFrames = {
        lineId,
        episodeNo: neighbors.episodeNo,
        series: neighbors.series,
        frames: assembled.frames,
        hasMain: assembled.hasMain,
        cached: false,
        elapsedMs: Date.now() - started,
        state: service.state(),
        notice: assembled.notice
      }
      // 主帧都没有就别缓存了：主人可能马上补上帧图，缓存住反而让他以为还坏着
      if (neighbors.main) cache.set(lineId, payload)
      return { ok: true, value: payload }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.LinesShotState)
    ipcMain.removeHandler(IpcChannel.LinesPickShotDir)
    ipcMain.removeHandler(IpcChannel.LinesShotFrames)
    cache.clear()
  }
}

/** 供壳层读一下"现在存的是哪个目录"（启动日志用；渲染层拿不到这个函数）。 */
export function currentShotsSetting(context: DbContext): string | null {
  if (!context.ok) return null
  try {
    return readShotsSetting(context.handle.db)
  } catch {
    return null
  }
}