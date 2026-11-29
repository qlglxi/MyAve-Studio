/**
 * IPC · 背景音乐通道（P2-T07）
 *
 * 五条 invoke，全部语义化：
 *   audio:list   -> AudioState       有什么曲子、选的是哪首、音量/静音/循环、缺曲时的说明
 *   audio:set    -> AudioResult      选一首（只能传"标识"）
 *   audio:import -> AudioResult      导入一个本地音频（**文件由主进程自己开对话框挑**）
 *   audio:remove -> AudioResult      删掉一首导入的曲子
 *   audio:prefs  -> AudioResult      改播放器偏好（音量/静音/循环）
 *
 * 为什么 `import` **不接收文件路径参数**：和背景图一个理由 ——
 * 一旦让渲染层递路径，渲染层就有了"让主进程读任意文件"的能力。
 * 这里反过来：主进程自己弹系统"打开"对话框，只把对话框返回的那个文件交给运行时。
 *
 * 自检便利：环境变量 `MYAVE_AUDIO_IMPORT_FILE` 可以指定一个文件顶替对话框（探针用）。
 * 这是**主进程自己的环境变量**，渲染层碰不到；不带这个变量时永远走真对话框。
 */
import { dialog, ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc-channels'
import type { AudioResult, AudioState } from '@shared/types'
import type { AudioRuntime } from '@main/audio/runtime'

/** 导入对话框的过滤器（与 PRD 要求的三种格式一致）。 */
const IMPORT_FILTERS = [
  { name: '音频（mp3 / wav / flac）', extensions: ['mp3', 'wav', 'flac'] },
  { name: '所有文件', extensions: ['*'] }
]

/** 把任意异常收成"给人看的、不含内部细节"的一句话。 */
function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.length > 200 ? message.slice(0, 200) : message
}

function requireRuntime(runtime: AudioRuntime | null): AudioRuntime {
  if (!runtime) throw new Error('背景音乐功能未就绪（主进程还没建好音乐目录）')
  return runtime
}

/** 弹"打开"对话框拿一个文件；取消返回 null。自检时用环境变量顶替。 */
async function pickAudioFile(): Promise<string | null> {
  const override = (process.env.MYAVE_AUDIO_IMPORT_FILE ?? '').trim()
  if (override !== '') return override

  const result = await dialog.showOpenDialog({
    title: '选一首背景音乐',
    buttonLabel: '用这首',
    properties: ['openFile'],
    filters: IMPORT_FILTERS
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
}

/** 注册五条音乐通道；返回反注册函数。
 *  `onManualPick`：主人**自己点选**曲子之后要做的联动解耦（P2-T08：手动挑过 = 固定住）。 */
export function registerAudioHandlers(
  getRuntime: () => AudioRuntime | null,
  onManualPick: () => void = () => undefined
): () => void {
  const ok = (state: AudioState): AudioResult => ({ ok: true, state })

  ipcMain.handle(IpcChannel.AudioList, (): AudioResult => {
    try {
      return ok(requireRuntime(getRuntime()).listState())
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.AudioSet, (_event, ref: unknown): AudioResult => {
    try {
      const state = requireRuntime(getRuntime()).select(ref)
      onManualPick()
      return ok(state)
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.AudioImport, async (): Promise<AudioResult> => {
    try {
      const runtime = requireRuntime(getRuntime())
      const file = await pickAudioFile()
      // 取消不是错误：如实回报"没导入"，界面别弹一脸红字
      if (file === null) return { ok: false, error: '没有选择文件（已取消）' }
      return ok(runtime.importFrom(file))
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.AudioRemove, (_event, ref: unknown): AudioResult => {
    try {
      return ok(requireRuntime(getRuntime()).remove(ref))
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.AudioPrefs, (_event, patch: unknown): AudioResult => {
    try {
      // 只认对象；里面的字段由运行时逐项校验（音量夹到 0~1、开关必须是布尔）
      const safe = patch && typeof patch === 'object' ? (patch as { volume?: unknown; muted?: unknown; loop?: unknown }) : {}
      return ok(requireRuntime(getRuntime()).setPrefs(safe))
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.AudioList)
    ipcMain.removeHandler(IpcChannel.AudioSet)
    ipcMain.removeHandler(IpcChannel.AudioImport)
    ipcMain.removeHandler(IpcChannel.AudioRemove)
    ipcMain.removeHandler(IpcChannel.AudioPrefs)
  }
}
