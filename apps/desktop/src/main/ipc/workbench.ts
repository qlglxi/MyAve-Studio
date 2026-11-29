/**
 * IPC · AI 工作台（P5-T01 检测 / P5-T02 引导）
 *
 * 两条 invoke：
 *   workbench:probe        -> 探一次 ComfyUI（四种状态如实回报）
 *   workbench:open-download-> 用系统浏览器打开**官方**下载页（白名单，多一个都不行）
 *
 * 规矩：
 *   · 探测地址固定 127.0.0.1:8188，渲染层改不了（任务书不要求可配；P5-T06 才谈自定义）；
 *   · 超时用网关的 3 秒常量，**绝不阻塞启动** —— 启动时的探测是"发了就不等"的；
 *   · 打开外部链接只认白名单里那一个官方地址，防止渲染层把它当"打开任意 URL"的口子。
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { randomUUID } from 'node:crypto'
import { IpcChannel } from '@shared/ipc-channels'
import {
  COMFYUI_DEFAULT_ENDPOINT,
  ALLOWED_EXTERNAL_URLS,
  checkpointsFromObjectInfo,
  gpuTier,
  validateWorkflow
} from '@shared/workbench'
import type {
  CheckpointListResult,
  GpuDevice,
  GpuProbeResult,
  WorkbenchHistoryResult,
  WorkbenchProbe,
  WorkbenchSubmitResult,
  WorkflowPickResult
} from '@shared/workbench'
import { probeComfyUi, defaultTransport } from '@main/gateway'
import type { ComfyUiProbeResult } from '@main/gateway'
import { createComfyClient } from '@main/gateway/comfy'
import { configuredInstallation, normalizePickedRoot, resourceRoot, saveInstallation } from '@main/workbench/installation'
import type { ComfyRunner } from '@main/workbench/process'
import type { OutputStore } from '@main/workbench/outputs'
import type { RunnerStartResult, RunnerStatus } from '@shared/workbench-runner'
import type { WorkbenchImage, WorkbenchOutputsResult, WorkbenchResources } from '@shared/workbench'
import { probeResources } from '@main/workbench/resources'
import { mergeCheckpointSources, scanCheckpointDirectory } from '@main/workbench/models'
import { applyDesign, buildWorkflow, describeCoverage, parseDesignInput, readDesign, validateDesign } from '@shared/workflow-design'
import type { WorkflowDesignParams } from '@shared/workflow-design'
import { applyPromptPatch } from '@shared/workflow-prompt'

/** 选好的工作流先存在主进程里（token → 图），渲染层拿不到图也拿不到路径 */
const pendingWorkflows = new Map<string, { graph: Record<string, unknown>; name: string; at: number }>()
const PENDING_TTL_MS = 10 * 60 * 1000

function purgePending(): void {
  const now = Date.now()
  for (const [token, entry] of pendingWorkflows) {
    if (now - entry.at > PENDING_TTL_MS) pendingWorkflows.delete(token)
  }
}

/** 建一个连默认地址的 ComfyUI 客户端 */
function comfyClient() {
  return createComfyClient({
    transport: defaultTransport,
    baseUrl: COMFYUI_DEFAULT_ENDPOINT,
    timeoutMs: 10_000
  })
}

function describe(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  return message.length > 240 ? message.slice(0, 240) : message
}

/** 网关探测结果 → 界面契约（顺手补上"装没装"与地址） */
export function toWorkbenchProbe(result: ComfyUiProbeResult, installed: boolean, installPath: string | null): WorkbenchProbe {
  return {
    state: result.state,
    detail: result.detail,
    latencyMs: result.latencyMs,
    version: result.version,
    devices: result.devices,
    endpoint: result.baseUrl ?? COMFYUI_DEFAULT_ENDPOINT,
    installed,
    installPath
  }
}

/** 探一次（导出给启动探针与自检复用） */
export async function probeWorkbench(): Promise<WorkbenchProbe> {
  const installation = configuredInstallation(app.getPath('userData'))
  const result = await probeComfyUi({
    transport: defaultTransport,
    baseUrl: COMFYUI_DEFAULT_ENDPOINT,
    detectedInstallation: () => installation.installed
  })
  return toWorkbenchProbe(result, installation.installed, installation.path)
}

export function registerWorkbenchHandlers(
  /** 进程管理器（P5-T07）：库/路径晚一步就绪时是 null，那几条通道会如实回报"没准备好" */
  getRunner: () => ComfyRunner | null = () => null,
  /** 打开今天的日志（路径由壳层算，渲染层递不了路径） */
  openLog: () => Promise<{ ok: true } | { ok: false; error: string }> = async () => ({
    ok: false,
    error: '日志位置还没准备好（库或目录没就绪）'
  }),
  /** 出图结果仓库（P5-T03）：取图 + 落盘 + 协议地址 */
  getOutputStore: () => OutputStore | null = () => null
): () => void {
  ipcMain.handle(IpcChannel.WorkbenchInstallDirectory, async (_event, action: unknown) => {
    try {
      const userData = app.getPath('userData')
      if (action === 'pick' || action === 'reset') {
        let directory: string | null = null
        if (action === 'pick') {
          const picked = await dialog.showOpenDialog({ title: '选择 ComfyUI 安装目录', properties: ['openDirectory'] })
          if (picked.canceled) return { ok: true, directory: configuredInstallation(userData).configured }
          directory = normalizePickedRoot(picked.filePaths[0])
          if (!directory) return { ok: false, error: '该目录没有可用的 ComfyUI 启动程序，请选择安装目录。' }
        }
        const runner = getRunner()
        if (runner && ['running', 'starting'].includes(runner.status().state)) {
          return { ok: false, error: '请先停止由 MyAve Studio 启动的 ComfyUI，再更换安装目录。' }
        }
        saveInstallation(userData, directory)
        runner?.setInstallPath(configuredInstallation(userData).path)
      } else if (action !== 'read') return { ok: false, error: '未知的目录操作' }
      return { ok: true, directory: configuredInstallation(userData).configured }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.WorkbenchProbe, async (): Promise<{ ok: true; probe: WorkbenchProbe } | { ok: false; error: string }> => {
    try {
      return { ok: true, probe: await probeWorkbench() }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.WorkbenchOpenDownload, async (): Promise<{ ok: true } | { ok: false; error: string }> => {
    try {
      const url = ALLOWED_EXTERNAL_URLS[0]
      await shell.openExternal(url)
      return { ok: true }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.WorkbenchPickWorkflow, async (): Promise<WorkflowPickResult> => {
    try {
      const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const options = {
        title: '选择 ComfyUI 工作流（API 格式 JSON）',
        buttonLabel: '用这个',
        properties: ['openFile'] as Array<'openFile'>,
        filters: [
          { name: 'ComfyUI 工作流', extensions: ['json'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      }
      const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
      if (picked.canceled || picked.filePaths.length === 0) return { ok: false, error: '没有选择文件（已取消）' }

      const filePath = picked.filePaths[0]
      let text: string
      try {
        text = readFileSync(filePath, 'utf8')
      } catch (err: unknown) {
        return { ok: false, error: `读不了这个文件：${describe(err)}` }
      }
      const checked = validateWorkflow(text)
      if (!checked.ok) return { ok: false, error: checked.error }

      purgePending()
      const token = randomUUID()
      pendingWorkflows.set(token, { graph: checked.graph, name: basename(filePath), at: Date.now() })
      /*
       * 顺带把参数读回来（只回认得出来的字段）：用户选了自己的图之后，
       * 设计表单可以接着改，而不是从空白开始 —— 但读不到的就是空的，不填默认值。
       */
      return {
        ok: true,
        token,
        info: {
          name: basename(filePath),
          nodeCount: checked.nodeCount,
          design: readDesign(checked.graph),
          coverage: describeCoverage(checked.graph)
        }
      }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.WorkbenchSubmit, async (_event, input: unknown): Promise<{ ok: true; result: WorkbenchSubmitResult } | { ok: false; error: string }> => {
    try {
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const token = typeof payload.token === 'string' ? payload.token : ''
      purgePending()
      const entry = pendingWorkflows.get(token)

      /*
       * 设计参数（工作流设计）：先校验再审，**渲染层不是可信边界**。
       * 校验不过就地拦下 —— 规格 3.2 规则二，非法工作流不丢给内核。
       */
      let designParams: WorkflowDesignParams | null = null
      if (payload.design !== undefined && payload.design !== null) {
        const parsed = parseDesignInput(payload.design)
        if (!parsed.ok) return { ok: false, error: `设计参数有问题：${parsed.error}` }
        const check = validateDesign(parsed.params)
        if (!check.ok) return { ok: false, error: check.errors.join(' ') }
        designParams = parsed.params
      }

      /*
       * 两条来源，优先级从高到低：
       *   1. 有 token —— 用用户选的那份图，设计参数作为**覆盖**写进去；
       *   2. 没 token 但有设计参数 —— 用 `buildWorkflow()` 现搭一份最小图。
       *
       * 第 2 条才是「工作流设计」的意义：不用碰 ComfyUI 前端也能出图。
       */
      let graph: Record<string, unknown>
      if (entry !== undefined) {
        graph = entry.graph
        pendingWorkflows.delete(token)
      } else if (!token && designParams !== null) {
        graph = buildWorkflow(designParams)
      } else {
        return { ok: false, error: '这次选的工作流已经过期（或已经提交过），请重新选一次文件' }
      }

      // 设计参数先写（含它自带的提示词），工坊的提示词后写 —— 工坊是最后一步，它说了算
      if (designParams !== null && entry !== undefined) {
        const designed = applyDesign(graph, designParams)
        if (!designed.ok) {
          const detail = Object.entries(designed.missing)
            .map(([role, reason]) => `${role}：${reason}`)
            .join('；')
          pendingWorkflows.set(token, entry)
          return { ok: false, error: `这份工作流缺关键环节，没法按表单改（${detail}）。要么换一份图，要么清空设计参数让软件现搭一份。` }
        }
        graph = designed.graph
      }

      /*
       * 提示词注入（P5-T04）：工坊拼出来的正/负提示词，在提交前写进工作流的
       * CLIPTextEncode 节点。没给 prompt 就照原样提交，行为与之前完全一致。
       *
       * `applyPromptPatch` 返回的是新的图（深拷贝），所以失败还回去的 entry.graph
       * 仍然是用户选的那份原件，重试不会被上一次的注入污染。
       */
      const rawPrompt = payload.prompt
      if (rawPrompt && typeof rawPrompt === 'object') {
        const patch = rawPrompt as Record<string, unknown>
        const patched = applyPromptPatch(graph, {
          positive: typeof patch.positive === 'string' ? patch.positive : undefined,
          negative: typeof patch.negative === 'string' ? patch.negative : undefined
        })
        if (!patched.ok) {
          if (entry !== undefined) pendingWorkflows.set(token, entry)
          return { ok: false, error: patched.error }
        }
        graph = patched.graph
      }

      const submitted = await comfyClient().submit(graph)
      if (!submitted.ok) {
        // 提交失败要把 token 还回去：界面还显示着"已选工作流"、按钮仍可点，
        // 不还的话用户点第二次只会收到「已经过期」的误导信息，只能重新选文件。
        // （提交前删是为了防重复提交的竞态；失败路径还回来不影响这个保证。）
        if (entry !== undefined) pendingWorkflows.set(token, entry)
        return { ok: false, error: `没提交成功：${submitted.error.message.slice(0, 200)}` }
      }
      return { ok: true, result: { promptId: submitted.value.promptId, number: submitted.value.number } }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.WorkbenchHistory, async (_event, input: unknown): Promise<{ ok: true; result: WorkbenchHistoryResult } | { ok: false; error: string }> => {
    try {
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const promptId = typeof payload.promptId === 'string' ? payload.promptId : ''
      if (promptId === '') return { ok: false, error: '任务号不对' }
      const history = await comfyClient().history(promptId)
      if (!history.ok) {
        return { ok: false, error: `读任务状态失败：${history.error.message.slice(0, 200)}` }
      }
      return {
        ok: true,
        result: {
          status: history.value.status,
          outputs: history.value.outputs,
          images: history.value.images,
          errorDetail: history.value.errorDetail
        }
      }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.WorkbenchGpu, async (): Promise<GpuProbeResult> => {
    try {
      const stats = await comfyClient().systemStats()
      if (!stats.ok) {
        return { ok: false, error: `读不到 GPU 信息：${stats.error.message.slice(0, 200)}` }
      }
      const devices: GpuDevice[] = stats.value.deviceList
      const tier = gpuTier(devices)
      const detail =
        devices.length === 0
          ? 'ComfyUI 没报任何计算设备（可能是没装 GPU 版本，或者对方没实现 /system_stats）'
          : `${devices.length} 个计算设备，档位：${tier}`
      return { ok: true, devices, tier, detail }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  /*
   * 资源目录（P5-T06 剩余）：只回答"该放哪、现在有没有、有几个文件"。
   * 不扫全盘、不递归、不下载 —— 模型永远由主人自己放进 ComfyUI。
   */
  ipcMain.handle(IpcChannel.WorkbenchResources, async (): Promise<{ ok: true; resources: WorkbenchResources } | { ok: false; error: string }> => {
    try {
      const installation = configuredInstallation(app.getPath('userData'))
      return { ok: true, resources: probeResources(resourceRoot(installation.path)) }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  /*
   * checkpoint 清单（工作流设计要用）。
   *
   * 先问内核（`/object_info/CheckpointLoaderSimple`）—— 它报的名字**自带子目录前缀**，
   * 拿去填 `ckpt_name` 一定能加载；问不到（没启动 / 老版本不吃带路径的路由）就退到
   * 扫 `<安装目录>/models/checkpoints`。两路都空也**不算失败**，`note` 会写清是哪一种空，
   * 因为"不知道装在哪"和"目录在但没模型"下一步动作完全不同。
   */
  ipcMain.handle(IpcChannel.WorkbenchModels, async (): Promise<CheckpointListResult> => {
    let kernelFiles: string[] | null = null
    try {
      const info = await comfyClient().objectInfo('CheckpointLoaderSimple')
      if (info.ok) kernelFiles = checkpointsFromObjectInfo(info.value)
    } catch {
      // 内核这边出任何问题都只是"没问到"，不影响走目录那条路
    }

    let installPath: string | null = null
    try {
      installPath = configuredInstallation(app.getPath('userData')).path
    } catch {
      installPath = null
    }

    return mergeCheckpointSources(kernelFiles, scanCheckpointDirectory(resourceRoot(installPath)))
  })

  /*
   * 取输出图（P5-T03）：读 /history 拿三件套 → 逐张 /view 取字节 → 落盘成内容哈希 →
   * 回 `myave-output://image/<ref>`（渲染层拿不到路径，也读不到别的文件）。
   * 取不到的**如实计入 skipped**，不静默丢。
   */
  ipcMain.handle(IpcChannel.WorkbenchFetchOutputs, async (_event, input: unknown): Promise<{ ok: true; result: WorkbenchOutputsResult } | { ok: false; error: string }> => {
    try {
      const store = getOutputStore()
      if (!store) return { ok: false, error: '出图目录还没准备好（应用刚启动或库没开起来）' }
      const payload = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
      const promptId = typeof payload.promptId === 'string' ? payload.promptId : ''
      if (promptId === '') return { ok: false, error: '任务号不对' }

      const client = comfyClient()
      const history = await client.history(promptId)
      if (!history.ok) return { ok: false, error: `读任务状态失败：${history.error.message.slice(0, 200)}` }
      if (history.value.status === 'pending') return { ok: false, error: '这个任务还没画完，等它完成再取图' }
      if (history.value.status === 'error') {
        return { ok: false, error: `这个任务失败了：${history.value.errorDetail ?? 'ComfyUI 没给原因'}` }
      }

      const images: WorkbenchImage[] = []
      let skipped = 0
      let lastReason: string | null = null
      for (const file of history.value.images) {
        const read = await client.readOutput(file)
        if (!read.ok) {
          skipped += 1
          lastReason = read.error.message
          continue
        }
        const saved = store.save(read.value.body, file.filename)
        if (!saved.ok || !saved.image) {
          skipped += 1
          lastReason = saved.reason ?? '存不下来'
          continue
        }
        images.push(saved.image)
      }

      return {
        ok: true,
        result: {
          images,
          skipped,
          notice: skipped > 0 ? `有 ${skipped} 张没取到：${lastReason ?? '原因不明'}` : null
        }
      }
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  /*
   * 进程管理（P5-T07）。
   * 四条通道里没有一条收路径或命令行：渲染层只能说"启动/停止/看日志/现在什么状态"。
   */
  ipcMain.handle(IpcChannel.WorkbenchProcessStatus, async (): Promise<{ ok: true; status: RunnerStatus } | { ok: false; error: string }> => {
    const runner = getRunner()
    if (!runner) return { ok: false, error: '进程管理还没就绪（库或安装探测没跑完）' }
    return { ok: true, status: runner.status() }
  })

  ipcMain.handle(IpcChannel.WorkbenchProcessStart, async (): Promise<RunnerStartResult> => {
    const runner = getRunner()
    if (!runner) return { ok: false, error: '进程管理还没就绪（库或安装探测没跑完）' }
    try {
      runner.setInstallPath(configuredInstallation(app.getPath('userData')).path)
      return runner.start()
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  ipcMain.handle(IpcChannel.WorkbenchProcessStop, async (): Promise<RunnerStartResult> => {
    const runner = getRunner()
    if (!runner) return { ok: false, error: '进程管理还没就绪（库或安装探测没跑完）' }
    return runner.stop()
  })

  ipcMain.handle(IpcChannel.WorkbenchOpenLog, async (): Promise<{ ok: true } | { ok: false; error: string }> => {
    try {
      return await openLog()
    } catch (err: unknown) {
      return { ok: false, error: describe(err) }
    }
  })

  return () => {
    ipcMain.removeHandler(IpcChannel.WorkbenchResources)
    ipcMain.removeHandler(IpcChannel.WorkbenchModels)
    ipcMain.removeHandler(IpcChannel.WorkbenchFetchOutputs)
    ipcMain.removeHandler(IpcChannel.WorkbenchProcessStatus)
    ipcMain.removeHandler(IpcChannel.WorkbenchProcessStart)
    ipcMain.removeHandler(IpcChannel.WorkbenchProcessStop)
    ipcMain.removeHandler(IpcChannel.WorkbenchOpenLog)
    ipcMain.removeHandler(IpcChannel.WorkbenchGpu)
    ipcMain.removeHandler(IpcChannel.WorkbenchInstallDirectory)
    ipcMain.removeHandler(IpcChannel.WorkbenchProbe)
    ipcMain.removeHandler(IpcChannel.WorkbenchOpenDownload)
    ipcMain.removeHandler(IpcChannel.WorkbenchPickWorkflow)
    ipcMain.removeHandler(IpcChannel.WorkbenchSubmit)
    ipcMain.removeHandler(IpcChannel.WorkbenchHistory)
    pendingWorkflows.clear()
  }
}
