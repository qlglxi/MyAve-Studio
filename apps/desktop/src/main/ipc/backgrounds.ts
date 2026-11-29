/**
 * IPC · 背景图通道（P2-T06）
 *
 * 五条 invoke，全部语义化：
 *   background:list   -> BackgroundState        现在有哪些背景图、选的是哪张、缺图时的回落说明
 *   background:set    -> BackgroundResult       选一张（只能传"标识"，传不了路径）
 *   background:import -> BackgroundResult       导入一张本地图片（**文件由主进程自己开对话框挑**）
 *   background:remove -> BackgroundResult       删掉一张导入的图
 *   （第五条是返回形状的统一：全部回 {ok,state} | {ok:false,error}，界面能如实显示失败原因）
 *
 * 为什么 `import` **不接收文件路径参数**：
 *   一旦让渲染层递路径，渲染层就有了"让主进程读任意文件"的能力（哪怕只是复制到 backgrounds 里，
 *   也等于一个任意文件读取原语）。所以这里反过来 —— 主进程自己弹系统"打开"对话框，
 *   只把**对话框返回的那个文件**交给运行时。渲染层能表达的只有"我要导入"这四个字。
 *
 * 自检便利：环境变量 `MYAVE_BG_IMPORT_FILE` 可以指定一个文件顶替对话框（探针用）。
 *   这是**主进程自己的环境变量**，渲染层碰不到；不带这个变量时永远走真对话框。
 */
import { dialog, ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import type { BackgroundState, BackgroundResult } from '@shared/types'
import type { BackgroundRuntime } from '@main/backgrounds/runtime'

/** 导入对话框的过滤器（与任务书要求的三种格式一致） */
const IMPORT_FILTERS = [
  { name: '图片（png / jpg / webp）', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
  { name: '所有文件', extensions: ['*'] }
]

/** 把任意异常收成"给人看的、不含内部细节"的一句话（和主题那几条一个规矩）。 */
function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.length > 200 ? message.slice(0, 200) : message
}

function requireRuntime(runtime: BackgroundRuntime | null): BackgroundRuntime {
  if (!runtime) throw new Error('背景图功能未就绪（主进程还没建好背景图目录）')
  return runtime
}

/** 弹"打开"对话框拿一个文件；取消返回 null。自检时用环境变量顶替。 */
async function pickImageFile(): Promise<string | null> {
  const override = (process.env.MYAVE_BG_IMPORT_FILE ?? '').trim()
  if (override !== '') return override

  const result = await dialog.showOpenDialog({
    title: '选一张背景图',
    buttonLabel: '用这张',
    properties: ['openFile'],
    filters: IMPORT_FILTERS
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
}

/** 注册五条背景图通道；返回反注册函数。
 *  `onManualPick`：主人**自己点选**背景图之后要做的联动解耦（P2-T08：手动挑过 = 固定住，
 *  以后切主题不再动它）。**只在这条"人点"的路上调** —— 联动自己套用时不走 IPC，也就不会把自己解耦。 */
export function registerBackgroundHandlers(
  getRuntime: () => BackgroundRuntime | null,
  onManualPick: () => void = () => undefined
): () => void {
  const ok = (state: BackgroundState): BackgroundResult => ({ ok: true, state })

  ipcMain.handle(IpcChannel.BackgroundList, (): BackgroundResult => {
    try {
      return ok(requireRuntime(getRuntime()).listState())
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.BackgroundSet, (_event, ref: unknown): BackgroundResult => {
    try {
      const state = requireRuntime(getRuntime()).select(ref)
      onManualPick()
      return ok(state)
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.BackgroundImport, async (): Promise<BackgroundResult> => {
    try {
      const runtime = requireRuntime(getRuntime())
      const file = await pickImageFile()
      // 取消不是错误：如实回报"没导入"，界面别弹一脸红字
      if (file === null) return { ok: false, error: '没有选择文件（已取消）' }
      return ok(runtime.importFrom(file))
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.BackgroundRemove, (_event, ref: unknown): BackgroundResult => {
    try {
      return ok(requireRuntime(getRuntime()).remove(ref))
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.BackgroundList)
    ipcMain.removeHandler(IpcChannel.BackgroundSet)
    ipcMain.removeHandler(IpcChannel.BackgroundImport)
    ipcMain.removeHandler(IpcChannel.BackgroundRemove)
  }
}
