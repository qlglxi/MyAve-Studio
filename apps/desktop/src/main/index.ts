import { app, BrowserWindow, dialog } from 'electron'
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { IpcChannel } from '@shared/ipc-channels'
import type { DbStatus } from '@shared/types'
import { createMainWindow } from './window'
import {
  ensureParentDir,
  resolveAudioStorageDir,
  resolveBackgroundStorageDir,
  resolveBuiltinAudioDir,
  resolveBuiltinBackgroundDir,
  resolveDbFile,
  resolveSchemaFile,
  resolveSeedDir,
  resolveShotsLibraryDir
} from './data-paths'
import {
  countLines,
  describeDbStatus,
  describeSeedResult,
  openDatabase,
  probeFts,
  readAudioSetting,
  readBackgroundSetting,
  readShotsSetting,
  readDbStatus,
  readSetting,
  readTheme,
  readThemeLink,
  readThemeLinkage,
  describePersonaRefresh,
  refreshDefaultCharacters,
  seedDefaults,
  writeThemeLink
} from './data'
import type { DbHandle } from './data'
import { registerIpcHandlers } from './ipc'
import type { DbContext, IpcRegistration } from './ipc'
import type { ThemeLinkageBridge } from './ipc/theme'
import { applyThemeDefaultsOnStartup, setItemLink, syncMediaToTheme } from './theme/linkage'
import type { LinkageDeps } from './theme/linkage'
import type { ThemeName } from '@shared/theme'
import { createPetWindow, closePetWindow, getPetWindow, petWindowSnapshot, togglePetWindow } from './pet/window'
import type { CreatePetWindowOptions } from './pet/window'
import { createGatewayRuntime, createChatGateway, defaultTransport } from './gateway'
import type { GatewayRuntime } from './gateway'
import { SecretStore } from './data/secrets'
import { electronEncryption } from './security/encryption'
import { logSafe } from './security/log'
import { createCrashLogger, installProcessCrashHandlers } from './diagnostics/crash-log'
import type { CrashLogger } from './diagnostics/crash-log'
import { registerDiagnosticsHandler } from './ipc/diagnostics'
import { createAiService } from './ai/service'
import type { AiService } from './ai/service'
import { join } from 'node:path'
import { registerGlobalShortcut } from './theme/shortcut'
import { createReminderScheduler } from './pet/reminders'
import { probeWorkbench } from './ipc/workbench'
import type { ReminderScheduler } from './pet/reminders'
import type { ShortcutRegistration } from './theme/shortcut'
import { THEME_SHORTCUT } from '@shared/theme-shortcut'
import { createBackgroundRuntime } from './backgrounds/runtime'
import type { BackgroundRuntime } from './backgrounds/runtime'
import { attachBackgroundProtocol, describeBackgroundProtocol, registerBackgroundScheme } from './backgrounds/protocol'
import { createAudioRuntime } from './audio/runtime'
import type { AudioRuntime } from './audio/runtime'
import { attachAudioProtocol, describeAudioProtocol, registerAudioScheme } from './audio/protocol'
import { createComfyRunner, defaultLogName } from './workbench/process'
import type { ComfyRunner } from './workbench/process'
import { createBanterScheduler } from './pet/banter'
import type { BanterScheduler } from './pet/banter'
import { readPetSettings } from './data/pet-settings'
import { configuredInstallation } from './workbench/installation'
import { OUTPUT_SCHEME, createOutputStore, resolveOutputDirectory } from './workbench/outputs'
import type { OutputStore } from './workbench/outputs'
import { attachMediaProtocol, registerMediaScheme } from './media/protocol'
import { createShotService } from './lines/shots'
import type { ShotService } from './lines/shots'
import { attachShotProtocol, describeShotProtocol, registerShotScheme } from './lines/protocol'
import { registerShotHandlers } from './ipc/lines-shots'

/**
 * 主进程入口（壳层，P2-T01 骨架 + P2-T02 数据接入）。
 *
 * 职责边界：只做「应用生命周期 + 白名单 IPC 注册 + 把数据层句柄交给 IPC 层」。
 * 不写 SQL、不直接读业务文件、不发网络请求 —— 库走 data 层，外网走 gateway 层。
 */

/** 冒烟开关：环境变量 MYAVE_SMOKE=1 或命令行 --smoke。不显示窗口，打印标记后自动退出。 */
const isSmoke = process.env.MYAVE_SMOKE === '1' || process.argv.includes('--smoke')

/**
 * 打包版诊断：Windows 下打包产物是 GUI 子系统程序，**没有控制台**，
 * `MyAve Studio.exe --smoke` 打出来的那些自检行一个都收不到（实测踩过）。
 * 所以给一个开关：`MYAVE_TRACE=<文件路径>` 时把 stdout/stderr 同时追加进这个文件。
 * 只在显式设了变量时才生效，正常使用完全不写盘。
 */
function installTraceTee(): void {
  const tracePath = (process.env.MYAVE_TRACE ?? '').trim()
  if (tracePath === '') return
  const tee = (stream: NodeJS.WriteStream): void => {
    const original = stream.write.bind(stream)
    stream.write = ((chunk: unknown, ...rest: unknown[]): boolean => {
      try {
        appendFileSync(tracePath, typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'))
      } catch {
        // 诊断写盘失败不该影响应用本身
      }
      return (original as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof stream.write
  }
  tee(process.stdout)
  tee(process.stderr)
}

installTraceTee()

/** 冒烟兜底超时（毫秒）：这台机器万一起不了渲染进程，也不能把 electron 挂死在后台。 */
const SMOKE_TIMEOUT_MS = 15000

/** 库句柄与 IPC 注册表在壳层里的持有者（主进程单例）。 */
let dbContext: DbContext = { ok: false, error: '尚未初始化' }
/** 全局异常日志（第 7 周辅助功能）：ready 之后才建，因为要先拿到 userData 路径 */
let crashLogger: CrashLogger | null = null
/** 进程级异常钩子的卸载函数（退出时摘掉，免得热重载重复挂） */
let uninstallCrashHandlers: (() => void) | null = null
/** 渲染层报错通道的卸载函数 */
let disposeDiagnostics: (() => void) | null = null
/** 密钥加密存储（P2-T10/T11）：只有主进程持有；渲染层只能看到"有没有配过" */
let secrets: SecretStore | null = null
/** AI 配置服务（P2-T10~T14） */
let aiService: AiService | null = null
let handle: DbHandle | null = null
let ipc: IpcRegistration | null = null

/** 冒烟下"桌宠 ready 行已打印"的回执钩子（非冒烟时是 null，什么都不做）。 */
let petReadyHook: (() => void) | null = null

/** 主题全局快捷键的注册句柄（退出时要撤销，否则快捷键留在系统里） */
let themeShortcut: ShortcutRegistration | null = null
/** 桌面陪伴的提醒调度（DP-07）：设置里关着时它什么都不做 */
let reminderScheduler: ReminderScheduler | null = null
/** 两只互相吐槽（DP-09）：默认关；关着时不读台词池 */
let banterScheduler: BanterScheduler | null = null
/** 最后一次用户输入的时间（"长时间无操作"那条触发要用） */
let lastActivityAt = Date.now()

/**
 * 背景图运行时（P2-T06）。
 * 在 `app.whenReady()` 里建（要先算好内置图目录与 `<userData>/backgrounds`），
 * 库没开起来时保持 null —— 那几条 IPC 会如实回报"功能未就绪"，而不是崩掉。
 */
let backgrounds: BackgroundRuntime | null = null
/** 协议处理器摘除函数（退出时调） */
let detachBackgroundProtocol: (() => void) | null = null

/**
 * 背景音乐运行时（P2-T07）。和背景图同一套：whenReady 里建，库没开起来就留 null。
 */
let audio: AudioRuntime | null = null
/** 音频协议处理器摘除函数（退出时调） */
let detachAudioProtocol: (() => void) | null = null

/**
 * ComfyUI 进程管理（P5-T07）。
 * 只在"本机装了、但没跑"时才拉起；找不到可执行文件就停在 unsupported，不硬拉、不下载。
 */
let workbenchRunner: ComfyRunner | null = null
/** 今天的日志绝对路径（打开日志要用；只留在主进程） */
let workbenchLogFile: string | null = null
/** 出图结果仓库（P5-T03）：内容哈希落盘 + `myave-output://` 协议 */
let outputStore: OutputStore | null = null
let detachOutputProtocol: (() => void) | null = null

/** 画面预览（P3-T03）：帧图目录服务（设置 > 开发期自动发现），协议处理器与 IPC 的持有者 */
let shotService: ShotService | null = null
let detachShotProtocol: (() => void) | null = null
let disposeShots: (() => void) | null = null

/*
 * 自定义协议必须在 **app ready 之前**登记特权（Electron 硬要求），
 * 所以这两句写在模块顶层，不能塞进 whenReady 里。
 * 之后 whenReady 里才把真正的处理器挂上（那时才有库句柄与目录）。
 */
registerBackgroundScheme()
registerAudioScheme()
// 出图结果（P5-T03）：同样是自定义协议，登记特权也必须在 app ready 之前
registerMediaScheme(OUTPUT_SCHEME)
// 台词画面（P3-T03）：同上，必须赶在 ready 之前登记
registerShotScheme()

/**
 * 网关运行时（对外唯一出口的持有者）。
 * 启动时**只建对象、不发任何请求** —— 外部服务绝不能拖慢启动（P5-T01 的红线）。
 * 密钥同样在启动时不取：等主人真去发起聊天 / 测连通性时再由网关向数据层要。
 */
let gateway: GatewayRuntime = createGatewayRuntime()

/**
 * 启动时开库 + 自动迁移（task P2-T02 step 1）。
 * 走的是数据层，壳层只负责**算路径**（数据层不许 import electron）。
 */
function initializeDatabase(): void {
  const dbFile = resolveDbFile({
    isPackaged: app.isPackaged,
    userDataPath: app.getPath('userData'),
    appPath: app.getAppPath()
  })
  const schemaFile = resolveSchemaFile({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath()
  })

  try {
    ensureParentDir(dbFile)
    handle = openDatabase({ file: dbFile, schema: schemaFile })
    dbContext = { ok: true, handle }

    const migrated = handle.migrated
    process.stdout.write(
      `DB_READY file=${dbFile} schema=${schemaFile} ` +
        `applied=[${migrated.applied.join(',')}] version=${migrated.version} tokenizer=${migrated.tokenizer} ` +
        `ftsRoundTrip=${probeFts(handle) ? 'ok' : 'fail'}\n`
    )
    for (const warning of handle.warnings) {
      process.stderr.write(`[data] 启动自检告警：${warning}\n`)
    }

    // 首次启动播种：装出来的应用没人替它跑 Python 的 db/seed_*.py，
    // 不播的话装完就是空库（characters=0 episodes=0，P4 的十个默认角色直接塌）。
    // onlyIfEmpty：库里已经有数据就跳过，绝不覆盖主人改过的角色卡。
    try {
      const seedDir = resolveSeedDir({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath()
      })
      const seeded = seedDefaults(handle.db, { seedDir, onlyIfEmpty: true })
      process.stdout.write(`DB_SEED dir=${seedDir} ${describeSeedResult(seeded)}\n`)
      // 老库里已经有 10 个人，上面那步永远不会动它们；人设换了一批就得单独推一次
      // （只换 persona/greeting/example_dialogue/temperature，配色与开关不动）
      const refreshed = refreshDefaultCharacters(handle.db, { seedDir })
      process.stdout.write(`DB_PERSONA ${describePersonaRefresh(refreshed)}\n`)
    } catch (err: unknown) {
      // 播种失败不该拦住应用启动：界面会显示空列表，但至少能用
      process.stderr.write(`[data] 首次播种失败：${err instanceof Error ? err.message : String(err)}\n`)
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    dbContext = { ok: false, error: message }
    process.stderr.write(`[data] 开库失败：${message}\n`)
  }
}

/**
 * 冒烟时注入渲染层的探针：读壳层 DOM，再切一次路由，返回切前 / 切后的对比。
 * 注：这是自检代码，只在 MYAVE_SMOKE / --smoke 下执行；正常启动完全不会跑。
 */
const SMOKE_DOM_PROBE = `(async () => {
  const read = () => {
    const heading = document.querySelector('h1')
    return {
      navLinks: document.querySelectorAll('.nav__link').length,
      heading: heading ? heading.textContent.trim() : null
    }
  }
  const before = read()
  location.hash = '#/chat'
  await new Promise((resolve) => setTimeout(resolve, 300))
  return JSON.stringify({ ...before, afterHash: location.hash, afterHeading: read().heading })
})()`

/**
 * 冒烟自检：验证「空窗口能起来 + 壳层渲染出来了 + 路由能切 + preload 白名单通道能通 +
 * 渲染层经白名单通道真读到了真库」。只读，不写任何业务数据。
 * 打印 WINDOW_READY 后退出，方便机器验证而不用在屏幕上留一个窗口。
 */
function scheduleSmokeExit(win: BrowserWindow): void {
  let finished = false
  const finish = (): void => {
    if (finished) return
    finished = true
    app.quit()
  }

  // 桌宠窗口 ready（DP-01）：主窗口那串断言跑完前它早就 ready 了；
  // 15 秒兜底也留一条 FAIL 行，免得"桌宠没起来"这件事在冒烟输出里查无实据。
  let petLineDone = false
  const petTimer = setTimeout(() => {
    if (petLineDone) return
    petLineDone = true
    process.stdout.write('PET_WINDOW_READY_FAIL 等桌宠窗口 ready 超时\n')
  }, SMOKE_TIMEOUT_MS - 2000)
  petReadyHook = () => {
    if (petLineDone) return
    petLineDone = true
    clearTimeout(petTimer)
  }

  win.webContents.once('did-finish-load', () => {
    process.stdout.write('WINDOW_READY\n')
    void (async () => {
      try {
        const info: unknown = await win.webContents.executeJavaScript('window.myave.getAppInfo()', true)
        process.stdout.write('IPC_APPINFO_OK ' + JSON.stringify(info) + '\n')
      } catch (err: unknown) {
        process.stdout.write('IPC_APPINFO_FAIL ' + String(err) + '\n')
      }

      try {
        const dom: unknown = await win.webContents.executeJavaScript(SMOKE_DOM_PROBE, true)
        process.stdout.write('RENDERER_DOM ' + String(dom) + '\n')
      } catch (err: unknown) {
        process.stdout.write('RENDERER_DOM_FAIL ' + String(err) + '\n')
      }

      // 第 5 条自检：渲染层经 db:status 白名单通道拿到真库的状态
      try {
        const status = (await win.webContents.executeJavaScript('window.myave.dbStatus()', true)) as DbStatus
        process.stdout.write('DB_STATUS ' + JSON.stringify(status) + '\n')
        const tableSet = new Set(status.tables ?? [])
        const expected = ['episodes', 'lines', 'characters', 'sessions', 'messages', 'settings', 'lines_fts']
        const missing = expected.filter((t) => !tableSet.has(t))
        const counts = Object.fromEntries((status.counts ?? []).map((c) => [c.name, c.rows]))
        process.stdout.write(
          'DB_SUMMARY ' +
            JSON.stringify({
              schemaVersion: status.schemaVersion,
              journalMode: status.journalMode,
              foreignKeys: status.foreignKeys,
              foreignKeysEnforced: status.foreignKeysEnforced,
              counts,
              ftsRows: status.ftsRows,
              missingExpectedTables: missing,
              file: status.file
            }) +
            '\n'
        )
      } catch (err: unknown) {
        process.stdout.write('DB_STATUS_FAIL ' + String(err) + '\n')
      }

      // 另外两条白名单通道也真跑一次（证明「语义化查询」不是空壳）
      try {
        const chars: unknown = await win.webContents.executeJavaScript('window.myave.listCharacters()', true)
        const eps: unknown = await win.webContents.executeJavaScript('window.myave.listEpisodes()', true)
        const charCount = Array.isArray(chars) ? chars.length : -1
        const epCount = Array.isArray(eps) ? eps.length : -1
        process.stdout.write(`DB_LISTS characters=${charCount} episodes=${epCount}\n`)
      } catch (err: unknown) {
        process.stdout.write('DB_LISTS_FAIL ' + String(err) + '\n')
      }

      finish()
    })()
  })

  setTimeout(() => {
    if (finished) return
    process.stdout.write('WINDOW_READY_TIMEOUT\n')
    finish()
  }, SMOKE_TIMEOUT_MS)
}

/** 桌宠窗口建起来之后打印的一行（冒烟与真机都打，机器可核对）。 */
function logPetWindowReady(resolved: Parameters<typeof petWindowSnapshot>[1]): void {
  const win = getPetWindow()
  if (!win) return
  process.stdout.write('PET_WINDOW_READY ' + JSON.stringify(petWindowSnapshot(win, resolved)) + '\n')
  petReadyHook?.()
}

/**
 * 起桌宠窗口（DP-01）。
 * 库没开起来也不拦：位置记忆降级为"每次主屏右下角"，照常起窗（位置问题绝不能让桌宠消失）。
 */
function initializePetWindow(options: CreatePetWindowOptions = {}): void {
  try {
    const { window: petWin, resolved } = createPetWindow({
      db: dbContext.ok ? dbContext.handle.db : null,
      autoShow: !isSmoke,
      ...options
    })

    if (resolved.source === 'fallback') {
      // 多显示器兜底：保存的坐标已不在任何屏幕的 workArea 内（换过显示器 / 拔过扩展屏 / 库里的脏值）
      process.stdout.write(
        'PET_POSITION_FALLBACK ' +
          JSON.stringify({ saved: resolved.saved, used: resolved.bounds, display: resolved.display.label }) +
          '\n'
      )
    }
    // 位置记忆的启动结论：source 说明这次是"照上次的坐标"还是"回落 / 首次"
    process.stdout.write(
      'PET_POSITION_RESOLVED ' +
        JSON.stringify({
          source: resolved.source,
          bounds: resolved.bounds,
          saved: resolved.saved,
          display: resolved.display.label
        }) +
        '\n'
    )

    const emitReady = (): void => {
      logPetWindowReady(resolved)
    }
    if (petWin.webContents.isLoadingMainFrame()) {
      petWin.webContents.once('did-finish-load', emitReady)
    } else {
      emitReady()
    }

    petWin.once('closed', () => {
      process.stdout.write('PET_WINDOW_CLOSED\n')
    })
  } catch (err: unknown) {
    process.stderr.write(`[pet] 桌宠窗口起不来：${err instanceof Error ? err.message : String(err)}\n`)
  }
}

/**
 * 两只互相吐槽（DP-09）。
 *
 * 台词池读 `db/seed/pet-banters.json`（与 characters / episodes 同一份 seed 目录）。
 * 默认关：设置里 `banterEnabled` 为 true 之前，**连文件都不会打开**。
 */
function initializeBanter(): void {
  if (!dbContext.ok) {
    process.stderr.write('[pet] 库没就绪，跳过互相吐槽\n')
    return
  }
  const seedDir = resolveSeedDir({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath()
  })
  const db = dbContext.handle.db
  banterScheduler = createBanterScheduler({
    poolFile: () => join(seedDir, 'pet-banters.json'),
    isEnabled: () => {
      try {
        return readPetSettings(db).banterEnabled
      } catch {
        return false
      }
    },
    maxPerHour: () => {
      try {
        return readPetSettings(db).banterMaxPerHour
      } catch {
        return 0
      }
    },
    send: (line) => {
      const win = getPetWindow()
      if (win && !win.isDestroyed()) win.webContents.send(IpcChannel.PetBanter, line)
    },
    lastInteraction: () => lastActivityAt
  })
  banterScheduler.start()
  process.stdout.write(
    'PET_BANTER_READY ' +
      JSON.stringify({ pool: join(seedDir, 'pet-banters.json'), enabled: readPetSettings(db).banterEnabled }) +
      '\n'
  )
}

/**
 * 起背景图运行时（P2-T06）：算好两个目录 —— **内置**（`assets/theme`，两套默认图位）
 * 与**导入**（`<userData>/backgrounds`）—— 再把自定义协议的处理器挂上。
 * 库没开起来就不建（选择要写 settings 表），那几条 IPC 会回报"未就绪"。
 */
function initializeBackgrounds(): void {
  if (!dbContext.ok) {
    process.stderr.write('[backgrounds] 库没就绪，背景图功能暂不可用\n')
    return
  }
  const builtinDirectory = resolveBuiltinBackgroundDir({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath()
  })
  const storageDirectory = resolveBackgroundStorageDir(app.getPath('userData'))

  backgrounds = createBackgroundRuntime({
    db: dbContext.handle.db,
    registerProtocol: (_scheme, handler) => {
      detachBackgroundProtocol = attachBackgroundProtocol(handler)
    },
    builtinDirectory,
    storageDirectory
  })
  backgrounds.register()

  // 内置图缺不缺逐个报出来：P6-T03 还没出图，所以内置两位现在**就是空的**
  //（2026-10-13 主人指示"需要插画的地方一律留空"，占位图已删）——这行日志是那件事的证据
  const state = backgrounds.listState()
  process.stdout.write(
    'BACKGROUND_READY ' +
      JSON.stringify({
        builtinDirectory,
        storageDirectory,
        protocol: describeBackgroundProtocol(),
        effective: state.effective,
        slots: state.slots.map((slot) => ({ ref: slot.ref, kind: slot.kind, available: slot.available })),
        notice: state.notice
      }) +
      '\n'
  )
}

/**
 * 起背景音乐运行时（P2-T07）：算好两个目录 —— **内置**（`assets/audio`，两首位子）
 * 与**导入**（`<userData>/audio`）—— 再把音频自定义协议的处理器挂上。
 * 与背景图同一套；库没开起来就不建（选择与偏好都要写 settings 表）。
 */
function initializeAudio(): void {
  if (!dbContext.ok) {
    process.stderr.write('[audio] 库没就绪，背景音乐功能暂不可用\n')
    return
  }
  const builtinDirectory = resolveBuiltinAudioDir({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath()
  })
  const storageDirectory = resolveAudioStorageDir(app.getPath('userData'))

  audio = createAudioRuntime({
    db: dbContext.handle.db,
    registerProtocol: (_scheme, handler) => {
      detachAudioProtocol = attachAudioProtocol(handler)
    },
    builtinDirectory,
    storageDirectory
  })
  audio.register()

  // 内置曲子缺不缺逐个报出来：选曲是主人的审美决定（P6-T04），
  // 在主人定下之前这里如实报"没有曲子"，界面就写"曲子还没到位"，绝不放替代音乐
  const state = audio.listState()
  process.stdout.write(
    'AUDIO_READY ' +
      JSON.stringify({
        builtinDirectory,
        storageDirectory,
        protocol: describeAudioProtocol(),
        effective: state.effective,
        prefs: state.prefs,
        slots: state.slots.map((slot) => ({ ref: slot.ref, kind: slot.kind, available: slot.available, format: slot.format })),
        notice: state.notice
      }) +
      '\n'
  )
}

/**
 * 起画面预览（P3-T03）：帧图目录服务 + `myave-shot://` 协议 + 三条 IPC。
 *
 * 目录优先级：主人选的（settings `lines.shotsDir`）> 开发期自动发现的 `<仓库根>/mygo/out`
 * （或它下面的 `shots`）> 没有。**库没开起来也建服务**：没有设置时还能用自动发现的那个目录，
 * 只是"选目录"会失败（要写 settings），界面上会如实报。
 *
 * 这里**不做任何 ffmpeg / 视频解码**：帧图是 mygo 工具链已经抽好的（4136 张），
 * 应用只负责"把相对路径变成只读地址 → 按地址取字节"。
 */
function initializeShots(): void {
  const fallback = resolveShotsLibraryDir({
    isPackaged: app.isPackaged,
    userDataPath: app.getPath('userData'),
    appPath: app.getAppPath()
  })

  shotService = createShotService({
    rootDir: () => {
      if (dbContext.ok) {
        try {
          const stored = readShotsSetting(dbContext.handle.db)
          if (stored) return stored
        } catch {
          // 设置读不出来就退回自动发现的目录：不因为一条设置把整个画面功能关掉
        }
      }
      return fallback
    }
  })

  detachShotProtocol = attachShotProtocol((url) => shotService?.handle(url) ?? null)
  disposeShots = registerShotHandlers(dbContext, () => shotService)

  let configured: string | null = null
  if (dbContext.ok) {
    try {
      configured = readShotsSetting(dbContext.handle.db)
    } catch {
      configured = null
    }
  }
  const state = shotService.state()
  process.stdout.write(
    'SHOTS_READY ' +
      JSON.stringify({
        fallback,
        configured,
        protocol: describeShotProtocol(),
        rootDir: state.rootDir,
        framesReady: state.framesReady,
        frameCount: state.frameCount,
        notice: state.notice
      }) +
      '\n'
  )
}

/**
 * 三合一联动（P2-T08）的桥：把"背景图 / 音乐运行时 + 库"装配给 IPC 层。
 *
 * 逻辑本身在 `main/theme/linkage.ts`（纯函数、可自检），这里只提供四项能力：
 *   读/写联动标记、判断主题那套素材有没有、以及套用它。
 * 任何一项在库没就绪时都退化成 no-op —— 主题切换绝不能因为联动而失败。
 */
function createThemeLinkageDeps(): LinkageDeps {
  /** 主题对应的内置位标识：两套内置位与两套主题同名（mygo / mujica），所以不需要第二份映射表 */
  const refOf = (theme: ThemeName): string => `builtin:${theme}`

  return {
    readLink: (item) => {
      if (!dbContext.ok) return true
      return readThemeLink(dbContext.handle.db, item)
    },
    writeLink: (item, linked) => {
      if (!dbContext.ok) return
      writeThemeLink(dbContext.handle.db, item, linked)
    },
    isAvailable: (item, theme) => {
      const slot = item === 'background' ? backgrounds?.listState().slots : audio?.listState().slots
      return Boolean(slot?.find((s) => s.ref === refOf(theme))?.available)
    },
    apply: (item, theme) => {
      // **内部套用**：直接走运行时的 select，不经过 IPC —— 于是不会被"手动挑选即解耦"那条规则清掉标记
      if (item === 'background') backgrounds?.select(refOf(theme))
      else audio?.select(refOf(theme))
    },
    hasStored: (item) => {
      if (!dbContext.ok) return true
      const stored = item === 'background' ? readBackgroundSetting(dbContext.handle.db) : readAudioSetting(dbContext.handle.db)
      return stored !== null
    }
  }
}

/** 把四项能力包成 IPC 用的桥（联动逻辑本身在 main/theme/linkage.ts）。 */
/**
 * 设置中心（P2-T10~T14）· 主进程侧接线。
 *
 * 三件事：
 *   1. 建**密钥存储**（加密文件放 userData 下；Windows 上底层是 DPAPI，密文绑当前 Windows 用户与本机）；
 *   2. 建 **AI 配置服务**：它把"配置（settings 表）+ 密钥（加密文件）+ 网关"拼起来，
 *      负责配置增删改查、一键连通性测试、用量累计与落库；
 *   3. 立刻 `refresh()` 一次：把**上次配好、这次开机**的配置激活成当前网关，
 *      否则界面会一直停在"未配置"（明明库里已经有配置和密钥）。
 *
 * 失败只打日志并留一个"未就绪"的服务：设置页会显示"数据库/加密通道还没就绪"，
 * 而不是白屏或假装能用。
 */
function initializeAi(): void {
  if (!dbContext.ok) {
    process.stderr.write('[ai] 库没就绪，跳过接口配置初始化\n')
    return
  }
  try {
    secrets = new SecretStore(join(app.getPath('userData'), 'secrets.bin'), electronEncryption)
    aiService = createAiService({
      getDb: () => (dbContext.ok ? dbContext.handle.db : null),
      getSecrets: () => createSecretPort(),
      createGateway: ({ config, secret, configId, onUsage }) =>
        createChatGateway({
          transport: defaultTransport,
          baseUrl: config.baseUrl,
          model: config.model,
          // 密钥只在主进程内交给网关：渲染层永远拿不到它，也拿不到"自己发请求"的能力
          secretProvider: (requested?: string) => (requested === undefined || requested === configId ? secret : null),
          onUsage
        }),
      onGatewayChanged: () => {
        // 能力描述（给状态条/设置页看）跟着变：不做别的副作用
      }
    })
    aiService.refresh()
    const state = aiService.state()
    process.stdout.write(
      'AI_READY ' +
        JSON.stringify({
          configs: state.list.length,
          activeId: state.activeId,
          keys: Object.values(state.hasKey).filter(Boolean).length,
          encryptionAvailable: state.encryptionAvailable,
          chat: aiService.currentGateway() ? 'configured' : 'unconfigured'
        }) +
        '\n'
    )
  } catch (err: unknown) {
    // 这里用 logSafe：即使异常信息里带了路径或密钥，也会被打码（P2-T11）
    logSafe(`接口配置初始化失败：${err instanceof Error ? err.message : String(err)}`, 'ai')
  }
}

/**
 * 把 `SecretStore` 包成 AI 服务要的那个端口。
 * 为什么要这一层：`SecretStore` 本身不知道"这台机器的加密通道可不可用"
 * （那是 safeStorage 的事），而"能不能存密钥"必须在保存之前就问清楚 ——
 * 否则主人填完一整页才被告知"存不了"。所以在壳层把两件事拼成一个干净的端口。
 */
function createSecretPort() {
  const store = secrets
  if (!store) return null
  return {
    has: (configId: string) => store.has(configId),
    loadInternal: (configId: string) => store.loadInternal(configId),
    save: (configId: string, key: string) => store.save(configId, key),
    delete: (configId: string) => store.delete(configId),
    available: () => {
      try {
        return electronEncryption.isEncryptionAvailable()
      } catch {
        return false
      }
    }
  }
}

/**
 * 起 ComfyUI 进程管理器（P5-T07）。
 *
 * 三件克制：
 *   · 只有探测到安装目录、且目录里真有 ComfyUI.exe / run_*.bat 才可能拉起（判断在 shared 里）；
 *   · 日志写 `<userData>/logs/comfyui-YYYYMMDD.log`，stdout/stderr 原样落盘，界面能一键定位；
 *   · 崩溃只重试一次 —— 这条约束在 main/workbench/process.ts 里，不在这里再写一份。
 *
 * 失败不拦启动：runner 保持 null，四条 IPC 会如实回报"还没就绪"。
 */
function initializeWorkbenchRunner(): void {
  try {
    const logDirectory = join(app.getPath('userData'), 'logs')
    mkdirSync(logDirectory, { recursive: true })
    workbenchLogFile = join(logDirectory, defaultLogName())

    const installation = configuredInstallation(app.getPath('userData'))
    workbenchRunner = createComfyRunner({
      exists: (path) => existsSync(path),
      // windowsHide：别蹦出黑窗口；stdio 只要管道，日志我们自己落盘
      spawn: (command, args, cwd) =>
        spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }),
      writeLog: (line) => {
        if (workbenchLogFile === null) return
        appendFileSync(workbenchLogFile, `[${new Date().toISOString()}] ${line}\n`)
      },
      logName: () => defaultLogName(),
      onStatus: (status) => {
        process.stdout.write(
          'WORKBENCH_RUNNER ' +
            JSON.stringify({
              state: status.state,
              command: status.commandName,
              restartsLeft: status.restartsLeft,
              auto: status.autoStarted
            }) +
            '\n'
        )
      }
    })
    workbenchRunner.setInstallPath(installation.path)
    process.stdout.write(
      'WORKBENCH_RUNNER_READY ' +
        JSON.stringify({ installed: installation.installed, path: installation.path, log: workbenchLogFile }) +
        '\n'
    )
  } catch (err: unknown) {
    workbenchRunner = null
    process.stderr.write(`[workbench] 进程管理起不来：${err instanceof Error ? err.message : String(err)}\n`)
  }
}

/** 打开今天的日志（文件管理器定位；文件还没写过就落到目录） */
async function openWorkbenchLog(): Promise<{ ok: true } | { ok: false; error: string }> {
  if (workbenchLogFile === null) return { ok: false, error: '日志位置还没准备好（启动流程没跑完）' }
  const { shell } = await import('electron')
  if (existsSync(workbenchLogFile)) {
    shell.showItemInFolder(workbenchLogFile)
    return { ok: true }
  }
  const directory = join(app.getPath('userData'), 'logs')
  const opened = await shell.openPath(directory)
  if (opened !== '') return { ok: false, error: `打不开日志目录：${opened}` }
  return { ok: true }
}

/**
 * 随应用启停（P5-T07 step 1）。
 * 默认开，但只在"装了、且现在没在跑"时才真的去拉 —— 主人自己开着 ComfyUI 时绝不去抢。
 * 设置项：`workbench.autoStart`，值为 '0' 表示关掉。
 */
function autoStartWorkbenchIfNeeded(): void {
  if (!dbContext.ok || workbenchRunner === null) return
  let enabled = true
  try {
    enabled = readSetting(dbContext.handle.db, 'workbench.autoStart') !== '0'
  } catch {
    enabled = true
  }
  if (!enabled) return

  void probeWorkbench()
    .then((probe) => {
      if (probe.installed && probe.state === 'not-running') {
        workbenchRunner?.autoStartIfInstalled(true, false)
      }
    })
    .catch(() => {
      // 探测失败就不自动拉：宁可让主人手动点，也不瞎起进程
    })
}

/**
 * 起出图结果仓库（P5-T03）。
 *
 * 图和背景图/音乐走同一套公共零件（内容哈希命名 + 目录白名单 + 协议地址形状），
 * 差别只在目录与 scheme：`<userData>/workbench-outputs` + `myave-output://image/<ref>`。
 * 建不起来就留 null —— 取图那条 IPC 会如实回"还没准备好"，界面不会白屏。
 */
function initializeOutputs(): void {
  try {
    const directory = resolveOutputDirectory(app.getPath('userData'))
    outputStore = createOutputStore(directory)
    detachOutputProtocol = attachMediaProtocol(OUTPUT_SCHEME, outputStore.handler, '出图结果')
    process.stdout.write(
      'WORKBENCH_OUTPUTS_READY ' +
        JSON.stringify({ directory, scheme: OUTPUT_SCHEME, stored: outputStore.list().length }) +
        '\n'
    )
  } catch (err: unknown) {
    outputStore = null
    process.stderr.write(`[workbench] 出图目录起不来：${err instanceof Error ? err.message : String(err)}\n`)
  }
}

function createThemeLinkageBridge(): ThemeLinkageBridge {
  const deps = createThemeLinkageDeps()
  return {
    onThemeChanged: (theme) => {
      const outcome = syncMediaToTheme(theme, deps)
      return { background: outcome.background, audio: outcome.audio }
    },
    read: () => {
      if (!dbContext.ok) return { background: true, audio: true }
      return readThemeLinkage(dbContext.handle.db)
    },
    set: (item, linked) => {
      if (!dbContext.ok) return { background: true, audio: true }
      const theme = readTheme(dbContext.handle.db)
      setItemLink(item, linked, deps, theme)
      return readThemeLinkage(dbContext.handle.db)
    }
  }
}

/*
 * 渲染进程 / 子进程没了也要留证据（第 7 周辅助功能）。
 * 这两类不是 JS 异常，进程级钩子抓不到，只能听 Electron 自己的事件。
 */
app.on('render-process-gone', (_event, _contents, details) => {
  crashLogger?.write('render-process-gone', `渲染进程退出：${details.reason}`, `exitCode=${details.exitCode}`)
})
app.on('child-process-gone', (_event, details) => {
  crashLogger?.write('child-process-gone', `子进程退出：${details.type} / ${details.reason}`, `exitCode=${details.exitCode}`)
})

app.whenReady().then(() => {
  /*
   * 全局异常日志（第 7 周辅助功能）。放在最前面：后面每一段初始化都可能抛错，
   * 抛了得有人记下来 —— 这正是"异常不崩溃、日志可追溯"那条素养目标的落点。
   */
  crashLogger = createCrashLogger({ directory: join(app.getPath('userData'), 'logs') })
  const pruned = crashLogger.prune()
  uninstallCrashHandlers = installProcessCrashHandlers(crashLogger, {
    onFatal: (summary) => {
      // 同一天同一类致命错误只弹一次（判断在 crash-log 里）；弹窗本身失败也不能带崩应用
      try {
        dialog.showErrorBox('MyAve Studio 遇到问题', `${summary}\n\n日志：${crashLogger?.filePath() ?? ''}`)
      } catch {
        // 弹不出来就算了，日志已经写下了
      }
    },
    stdout: (line) => process.stdout.write(line)
  })
  disposeDiagnostics = registerDiagnosticsHandler(crashLogger)
  process.stdout.write('CRASH_LOG_READY ' + JSON.stringify({ file: crashLogger.filePath(), pruned }) + '\n')

  // 先开库（含自动迁移），再注册通道，最后开窗 —— 渲染层第一帧就能查到数据
  initializeDatabase()
  // 背景图（P2-T06）：目录 + 自定义协议 + 清单。库没开起来时它自己会跳过
  initializeBackgrounds()

  // 背景音乐（P2-T07）：同一套（目录 + 音频协议 + 清单 + 偏好）
  initializeAudio()

  // 台词画面（P3-T03）：帧图目录 + 只读协议 + 三条通道（素材是 mygo 抽好的，不在这里抽）
  initializeShots()

  // 三合一联动（P2-T08）：把"主题自带的默认背景图 / 音乐"在启动时填上。
  // 只在主人**从来没选过**、且那一项跟随主题、且主题那套有素材时才动手；
  // 三个媒体模块都建好之后才调，失败也只打日志（绝不拖住启动）。
  if (dbContext.ok && backgrounds && audio) {
    try {
      const outcome = applyThemeDefaultsOnStartup(readTheme(dbContext.handle.db), createThemeLinkageDeps())
      process.stdout.write('THEME_LINKAGE_STARTUP ' + JSON.stringify(outcome) + '\n')
    } catch (err: unknown) {
      process.stderr.write(`[linkage] 启动填默认媒体失败：${err instanceof Error ? err.message : String(err)}\n`)
    }
  }

  // 主题全局快捷键（P2-T05）：注册要趁 windows 还没建也行的时机；
  // 抢不到（被别的软件占了）不算失败 —— 状态如实报给界面，渲染层补窗口内兜底。
  themeShortcut = registerGlobalShortcut({
    accelerator: THEME_SHORTCUT,
    onTrigger: () => {
      const target = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.getTitle() !== 'MyAvePet')
      target?.webContents.send(IpcChannel.ThemeToggle)
    }
  })
  process.stdout.write(
    'THEME_SHORTCUT ' +
      JSON.stringify({
        accelerator: THEME_SHORTCUT,
        available: themeShortcut.available,
        error: themeShortcut.error ?? null
      }) +
      '\n'
  )

  /*
   * 桌宠显示 / 隐藏（DP-05）。
   * 为什么必须有这个键盘口：穿透模式一开，鼠标事件就穿到下层了，**点不到桌宠本体**；
   * 所以留一个全局快捷键兜底：按一下切显示/隐藏，恢复显示时顺手把穿透关掉。
   */
  const petShortcut = registerGlobalShortcut({
    accelerator: 'Control+Shift+Alt+P',
    onTrigger: () => {
      togglePetWindow()
      const win = getPetWindow()
      if (win && win.isVisible()) win.setIgnoreMouseEvents(false)
    }
  })
  process.stdout.write(
    'PET_SHORTCUT ' +
      JSON.stringify({
        accelerator: 'Control+Shift+Alt+P',
        available: petShortcut.available,
        error: petShortcut.error ?? null
      }) +
      '\n'
  )

  // 设置中心（P2-T10~T14）：密钥加密存储 + AI 配置服务。
  // 放在背景音乐之后：它要等库与 safeStorage 都就绪（safeStorage 要 app ready 才可用）。
  initializeAi()

  // ComfyUI 进程管理（P5-T07）：先建 manager（不做任何动作），再按设置决定要不要自动拉起
  initializeWorkbenchRunner()
  // 出图结果仓库（P5-T03）：目录 + 自定义协议
  initializeOutputs()
  autoStartWorkbenchIfNeeded()

  ipc = registerIpcHandlers(
    dbContext,
    {
      status: () => ({ available: themeShortcut?.available ?? false, error: themeShortcut?.error })
    },
    // 背景图 / 背景音乐那几条通道拿的是**取值函数**而不是当时的对象：
    // 运行时可能在 ready 之后才建好（库晚一点开成功也一样能接上）
    () => backgrounds,
    () => audio,
    createThemeLinkageBridge(),
    () => aiService,
    () => aiService?.state() ?? { list: [], activeId: null, hasKey: {}, encryptionAvailable: false, notice: null },
    // DP-06：主窗口被关掉之后，点桌宠还能把聊天叫回来
    () => createMainWindow({ autoShow: true }),
    // DP-07：桌宠点了提醒气泡要能回写调度器的计时
    () => reminderScheduler,
    // P5-T07：ComfyUI 进程管理（启停 / 状态 / 日志）
    () => workbenchRunner,
    openWorkbenchLog,
    // P5-T03：出图结果仓库（取图 → 落盘 → 协议地址）
    () => outputStore
  )

  if (dbContext.ok) {
    process.stdout.write('DB_STATUS_LINE ' + describeDbStatus(readDbStatus(dbContext.handle)) + '\n')
  }

  // 台词检索（P3-T02）：通道随上面的 registerIpcHandlers 一起注册，退出时随 ipc.dispose() 注销。
  // 这里只报一行"库里现在有几条台词"——0 条是当前正常状态（字幕还没导入），不是故障。
  if (dbContext.ok) {
    try {
      process.stdout.write(
        'LINES_READY ' +
          JSON.stringify({ channel: IpcChannel.LinesSearch, lines: countLines(dbContext.handle.db) }) +
          '\n'
      )
    } catch (err: unknown) {
      process.stderr.write(`[lines] 台词条数读不出来：${err instanceof Error ? err.message : String(err)}\n`)
    }
  }

  // 网关层就位（P3~P5 的唯一出口）。这里只报能力，不出网、不取密钥。
  // 聊天的"配置好了没"以设置中心那条链为准（有生效配置 + 有密钥才算 configured）。
  gateway = createGatewayRuntime()
  process.stdout.write(
    'GATEWAY_READY ' +
      JSON.stringify({
        chat: aiService?.currentGateway() ? 'configured' : 'unconfigured',
        comfyui: gateway.describe().comfyui
      }) +
      '\n'
  )

  const win = createMainWindow({ autoShow: !isSmoke })

  // 桌宠是第二个窗口（DP-01）；冒烟下同样不显示，只打印规格行
  initializePetWindow()

  /*
   * 启动时顺带探一次 ComfyUI（P5-T01）：**发了就不等** ——
   * 探测最长 3 秒，决不允许它拖慢窗口出现。结论只写日志，界面自己会在挂载时再探一次。
   */
  void probeWorkbench()
    .then((probe) => {
      process.stdout.write(
        'WORKBENCH_PROBE ' +
          JSON.stringify({
            state: probe.state,
            installed: probe.installed,
            latencyMs: probe.latencyMs,
            endpoint: probe.endpoint
          }) +
          '\n'
      )
    })
    .catch(() => {
      // 探测失败不影响启动；界面点「重新检测」会再试
    })

  /*
   * 桌面陪伴的提醒调度（DP-07）。
   * 默认关着 —— 只有主人在设置里打开「陪伴提醒」之后，tick 才会真的做事。
   */
  if (dbContext.ok) {
    reminderScheduler = createReminderScheduler({
      db: dbContext.handle.db,
      getWindow: () => getPetWindow()
    })
    reminderScheduler.start()
  }

  // 两只互相吐槽（DP-09）：默认关，关着时连台词池都不读
  initializeBanter()

  // 记录最后一次输入：DP-09 的「长时间无操作」靠它判定（不监听键值，只看有没有动过）
  win.webContents.on('before-input-event', () => {
    lastActivityAt = Date.now()
  })

  if (isSmoke) scheduleSmokeExit(win)

  // 主窗口被关掉时，桌宠跟着关 —— 进程里不留一只看不见的幽灵窗口
  win.once('closed', () => {
    if (getPetWindow()) {
      closePetWindow()
      process.stdout.write('PET_CLOSED_WITH_MAIN\n')
    }
  })

  app.on('activate', () => {
    // macOS：点 dock 图标时若一个窗口都没有，就再开一个
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })
})

app.on('will-quit', () => {
  // 异常钩子与上报通道先摘掉：退出过程中再抛错不该再往日志里写半截
  uninstallCrashHandlers?.()
  uninstallCrashHandlers = null
  disposeDiagnostics?.()
  disposeDiagnostics = null
  crashLogger = null
  reminderScheduler?.stop()
  reminderScheduler = null
  banterScheduler?.stop()
  banterScheduler = null
  // ComfyUI 进程要收掉：留着会成为一个主人看不见的残留进程，还占着显存
  workbenchRunner?.dispose()
  workbenchRunner = null
  // 全局快捷键要从系统里撤销，否则应用关了它还占着这个组合键
  themeShortcut?.dispose()
  themeShortcut = null
  // 桌宠的位置先落盘（防抖里可能还压着最后一次拖动），再关窗，进程不留幽灵
  closePetWindow()
  // 自定义协议要摘掉（不然热重载 / 二次 ready 时 protocol.handle 会因重复注册而抛错）
  detachBackgroundProtocol?.()
  detachBackgroundProtocol = null
  backgrounds = null
  detachAudioProtocol?.()
  detachAudioProtocol = null
  audio = null
  // 出图结果的协议也要摘掉（否则热重载时 protocol.handle 会因重复注册而抛错）
  detachOutputProtocol?.()
  detachOutputProtocol = null
  outputStore = null
  // 画面预览：通道 + 协议一起摘
  disposeShots?.()
  disposeShots = null
  detachShotProtocol?.()
  detachShotProtocol = null
  shotService = null
  ipc?.dispose()
  ipc = null
  try {
    handle?.db.close()
  } catch (err: unknown) {
    process.stderr.write(`[data] 关库异常：${err instanceof Error ? err.message : String(err)}\n`)
  }
  handle = null
})

app.on('window-all-closed', () => {
  // 主窗口关掉后，桌宠不该把进程吊住（它 skipTaskbar，主人根本看不见它）
  if (getPetWindow()) closePetWindow()
  // macOS 习惯保留进程；其他平台直接退出
  if (process.platform !== 'darwin') app.quit()
})
