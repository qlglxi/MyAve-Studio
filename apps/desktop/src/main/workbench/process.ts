/**
 * ComfyUI 进程管理（P5-T07）
 *
 * 四件事，每件都克制：
 *   1. **拉起**：只在探测到安装目录、且目录里真有 ComfyUI.exe / run_*.bat 时才 spawn；
 *      找不到就如实报 unsupported，绝不下载、绝不假装。
 *   2. **收掉**：应用退出（dispose）或用户点「停止」时先 SIGTERM，3 秒不走再 SIGKILL。
 *   3. **崩溃只重试一次**：子进程非主动退出 → 记一条日志 → 重试一次 → 再崩就停在 crashed。
 *   4. **日志**：stdout/stderr 原样追加进 `<userData>/logs/comfyui-YYYYMMDD.log`，界面能一键打开。
 *
 * 关于 `running` 的含义：它只代表**进程还活着**，不代表 8188 端口已就绪 ——
 * 端口是否可用由 P5-T01 的探测回答（界面两个都显示，不合并成一个绿灯）。
 *
 * 本文件不 import electron：`spawn` / `exists` / `writeLog` 全部注入，单测喂假子进程。
 */
import { RUNNER_STATE_TEXT, runnerLogName } from '@shared/workbench-runner'
import { resolveInstalledLaunch } from './installation'
import type { RunnerStartResult, RunnerState, RunnerStatus } from '@shared/workbench-runner'

/** 子进程的最小接口（真实是 ChildProcess，自检喂 EventEmitter） */
export interface RunnerChild {
  pid?: number
  stdout?: { on: (event: 'data', listener: (chunk: unknown) => void) => unknown } | null
  stderr?: { on: (event: 'data', listener: (chunk: unknown) => void) => unknown } | null
  on: ((event: 'exit', listener: (code: number | null, signal: string | null) => void) => unknown) &
    ((event: 'error', listener: (error: Error) => void) => unknown)
  kill: (signal?: NodeJS.Signals) => boolean
}

export interface RunnerDeps {
  /** 判存在（默认 fs.existsSync 由壳层注入） */
  exists: (path: string) => boolean
  /** 真启动（默认 child_process.spawn 由壳层注入） */
  spawn: (command: string, args: string[], cwd?: string) => RunnerChild
  /** 追加一行日志（壳层负责建目录与时间戳） */
  writeLog: (line: string) => void
  /** 日志文件名（只给名字，界面拿不到路径） */
  logName: () => string
  /** 状态变化回调（壳层推给界面 / 打日志） */
  onStatus?: (status: RunnerStatus) => void
  /** 崩溃后多久重试（默认 1500ms；自检传 0 立即跑） */
  restartDelayMs?: number
  /** 状态变化的定时器实现（自检可注入同步执行） */
  setTimeoutFn?: (fn: () => void, ms: number) => unknown
  /** 取消定时器 */
  clearTimeoutFn?: (handle: unknown) => void
}

export interface ComfyRunner {
  status: () => RunnerStatus
  start: (options?: { auto?: boolean }) => RunnerStartResult
  stop: () => RunnerStartResult
  /** 应用退出时调：收进程且不再回调 */
  dispose: () => void
  /** 换了安装路径（重新检测后） */
  setInstallPath: (path: string | null) => void
  /** 给"随应用启停"用：装着但没跑才拉 */
  autoStartIfInstalled: (installed: boolean, running: boolean) => RunnerStartResult | null
}

const TERM_GRACE_MS = 3000

export function createComfyRunner(deps: RunnerDeps): ComfyRunner {
  let state: RunnerState = 'idle'
  let detail = RUNNER_STATE_TEXT.idle.hint
  let commandName: string | null = null
  let restartsLeft = 1
  let autoStarted = false
  let installPath: string | null = null
  let child: RunnerChild | null = null
  /** 用户/退出主动收的：这次 exit 不算崩溃 */
  let stoppingOnPurpose = false
  let disposed = false
  let restartTimer: unknown = null
  let killTimer: unknown = null
  const setTimer = deps.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimeoutFn ?? ((handle) => clearTimeout(handle as NodeJS.Timeout))

  function status(): RunnerStatus {
    return {
      state,
      detail,
      commandName,
      logName: deps.logName(),
      restartsLeft,
      autoStarted
    }
  }

  function emit(next: RunnerState, nextDetail: string): void {
    state = next
    detail = nextDetail
    if (!disposed) deps.onStatus?.(status())
  }

  function log(line: string): void {
    try {
      deps.writeLog(line)
    } catch {
      // 日志写不进去不该让进程管理崩掉
    }
  }

  function note(text: string): void {
    log(`[workbench] ${text}`)
  }

  function attachStreams(running: RunnerChild): void {
    const pipe = (stream: { on: (event: 'data', listener: (chunk: unknown) => void) => unknown } | null | undefined, label: string): void => {
      if (!stream) return
      stream.on('data', (chunk: unknown) => {
        const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')
        for (const line of text.split(/\r?\n/)) {
          if (line.trim() !== '') log(`[${label}] ${line}`)
        }
      })
    }
    pipe(running.stdout, 'out')
    pipe(running.stderr, 'err')
  }

  function onExit(code: number | null, signal: string | null): void {
    const hadChild = child !== null
    child = null
    if (!hadChild) return
    if (killTimer !== null) {
      clearTimer(killTimer)
      killTimer = null
    }

    if (stoppingOnPurpose || disposed) {
      stoppingOnPurpose = false
      note(`进程已按要求停止（code=${String(code)} signal=${String(signal)}）`)
      emit('stopped', `已停止（退出码 ${code === null ? '无' : String(code)}）`)
      return
    }

    note(`进程意外退出（code=${String(code)} signal=${String(signal)}）`)
    if (restartsLeft > 0) {
      restartsLeft -= 1
      emit('crashed', '它自己退出了，正在重试一次……')
      note('按约定自动重试一次')
      restartTimer = setTimer(() => {
        restartTimer = null
        if (disposed) return
        launch(false, true)
      }, deps.restartDelayMs ?? 1500)
      return
    }
    emit('crashed', `它自己退出了（退出码 ${code === null ? '无' : String(code)}），自动重试已经用掉，请看日志`)
  }

  function launch(auto: boolean, isRetry: boolean): RunnerStartResult {
    if (state === 'starting' || state === 'running') {
      return { ok: false, error: '它已经在跑了' }
    }
    const resolved = resolveInstalledLaunch(installPath, deps.exists)
    if (!resolved.ok) {
      commandName = null
      emit('unsupported', resolved.reason)
      return { ok: false, error: resolved.reason }
    }

    commandName = resolved.target.name
    autoStarted = auto
    if (!isRetry) restartsLeft = 1
    stoppingOnPurpose = false
    emit('starting', `正在启动 ${resolved.target.name}……`)
    note(`启动 ${resolved.target.command}${auto ? '（随应用启动）' : ''}${isRetry ? '（崩溃重试）' : ''}`)

    let running: RunnerChild
    try {
      running = deps.spawn(resolved.target.command, resolved.target.args, resolved.target.cwd)
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      note(`启动失败：${message}`)
      emit('stopped', `没能拉起来：${message}`)
      return { ok: false, error: `没能拉起来：${message}` }
    }

    child = running
    attachStreams(running)
    running.on('error', (err: Error) => {
      note(`子进程报错：${err.message}`)
      if (child === running) {
        child = null
        emit('stopped', `没能拉起来：${err.message}`)
      }
    })
    running.on('exit', (code: number | null, signal: string | null) => {
      onExit(code, signal)
    })

    // 起来后给一小段时间：能活着就认为 running（端口就绪另有探测）
    setTimer(() => {
      if (child === running && state === 'starting') {
        emit('running', `${resolved.target.name} 在跑（PID ${String(running.pid ?? '未知')}）；端口是否就绪看上面的检测`)
      }
    }, 800)

    return { ok: true, status: status() }
  }

  return {
    status,
    setInstallPath(path: string | null) {
      if (path !== installPath && state === 'unsupported') emit('idle', RUNNER_STATE_TEXT.idle.hint)
      installPath = path
    },
    start(options?: { auto?: boolean }): RunnerStartResult {
      if (disposed) return { ok: false, error: '应用正在退出，不再启动新进程' }
      return launch(options?.auto === true, false)
    },
    stop(): RunnerStartResult {
      if (child === null) {
        emit('stopped', '它本来就没在跑')
        return { ok: true, status: status() }
      }
      stoppingOnPurpose = true
      const running = child
      note('按要求停止进程（先 SIGTERM，3 秒不走再 SIGKILL）')
      try {
        running.kill('SIGTERM')
      } catch (err: unknown) {
        note(`发停止信号失败：${err instanceof Error ? err.message : String(err)}`)
      }
      emit('stopped', '已发停止信号，正在退出')
      killTimer = setTimer(() => {
        killTimer = null
        if (child !== running) return
        note('3 秒内没退出，强杀（SIGKILL）')
        try {
          running.kill('SIGKILL')
        } catch {
          // 已经没了就算了
        }
      }, TERM_GRACE_MS)
      return { ok: true, status: status() }
    },
    dispose(): void {
      disposed = true
      if (restartTimer !== null) {
        clearTimer(restartTimer)
        restartTimer = null
      }
      const running = child
      child = null
      stoppingOnPurpose = true
      if (running) {
        try {
          running.kill('SIGKILL')
        } catch {
          // 退出路径上不再抛
        }
      }
      if (killTimer !== null) {
        clearTimer(killTimer)
        killTimer = null
      }
    },
    autoStartIfInstalled(installed: boolean, running: boolean): RunnerStartResult | null {
      if (disposed) return null
      if (!installed || running) return null
      return launch(true, false)
    }
  }
}

/** 壳层用的默认日志名（同一天一个文件） */
export function defaultLogName(): string {
  return runnerLogName(new Date())
}
