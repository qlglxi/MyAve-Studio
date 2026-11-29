import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { createComfyRunner } from '../process'
import type { RunnerChild } from '../process'
import { resolveLaunchTarget, runnerLogName } from '@shared/workbench-runner'

/**
 * ComfyUI 进程管理（P5-T07）。
 *
 * 这里钉三件任务书明确禁止的事：
 *   · 找不到可执行文件时**不许硬 spawn**；
 *   · 崩溃**只许重试一次**（不是无限循环）；
 *   · 主动停止 / 应用退出时**不许把 exit 当崩溃**，也不许留进程。
 */

/** 假子进程：能手动触发 exit，能记录收到过什么信号 */
function fakeChild(): { child: RunnerChild; exit: (code: number | null, signal?: string | null) => void; kills: string[] } {
  const emitter = new EventEmitter()
  const kills: string[] = []
  const child = {
    pid: 4242,
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    on: (event: string, listener: (...args: unknown[]) => void) => emitter.on(event, listener),
    kill: (signal?: NodeJS.Signals) => {
      kills.push(signal ?? 'SIGTERM')
      return true
    }
  } as unknown as RunnerChild
  return {
    child,
    kills,
    exit: (code, signal = null) => emitter.emit('exit', code, signal)
  }
}

/** 手动可控的定时器：测试里 flush 才跑 */
function manualTimers(): { setTimeoutFn: (fn: () => void, ms: number) => unknown; flush: (maxMs?: number) => number } {
  const queue: Array<{ fn: () => void; ms: number }> = []
  return {
    setTimeoutFn: (fn: () => void, ms: number) => {
      queue.push({ fn, ms })
      return queue.length - 1
    },
    flush: (maxMs = Number.POSITIVE_INFINITY) => {
      let ran = 0
      for (;;) {
        const index = queue.findIndex((item) => item.ms <= maxMs)
        if (index === -1) break
        const [item] = queue.splice(index, 1)
        item.fn()
        ran += 1
      }
      return ran
    }
  }
}

function makeRunner(options: { exists?: (path: string) => boolean; installPath?: string | null } = {}) {
  const timers = manualTimers()
  const spawned: Array<{ command: string; args: string[] }> = []
  const logs: string[] = []
  const children: Array<ReturnType<typeof fakeChild>> = []
  const runner = createComfyRunner({
    exists: options.exists ?? (() => true),
    spawn: (command, args) => {
      spawned.push({ command, args })
      const next = fakeChild()
      children.push(next)
      return next.child
    },
    writeLog: (line) => logs.push(line),
    logName: () => runnerLogName(new Date(2026, 9, 21)),
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: () => {},
    restartDelayMs: 0
  })
  runner.setInstallPath(options.installPath === undefined ? 'C:\\ComfyUI' : options.installPath)
  return { runner, timers, spawned, logs, children }
}

test('没有安装路径：如实报 unsupported，一个进程都不拉', () => {
  const { runner, spawned } = makeRunner({ installPath: null })
  const result = runner.start()
  assert.equal(result.ok, false)
  assert.equal(runner.status().state, 'unsupported')
  assert.equal(spawned.length, 0)
  assert.equal(runner.status().commandName, null)
})

test('有目录但没有 ComfyUI.exe / run_*.bat：也不硬 spawn', () => {
  const { runner, spawned } = makeRunner({ exists: () => false })
  const result = runner.start()
  assert.equal(result.ok, false)
  assert.equal(runner.status().state, 'unsupported')
  assert.equal(spawned.length, 0)
})

test('找到 ComfyUI.exe：拉一次，先 starting，活着就是 running', () => {
  const { runner, spawned, timers } = makeRunner({ exists: (path) => path.endsWith('ComfyUI.exe') })
  const result = runner.start()
  assert.equal(result.ok, true)
  assert.equal(spawned.length, 1)
  assert.ok(spawned[0].command.endsWith('ComfyUI.exe'))
  assert.equal(runner.status().state, 'starting')

  timers.flush(1000)
  assert.equal(runner.status().state, 'running')
  assert.equal(runner.status().commandName, 'ComfyUI.exe')
})

test('已经在跑时再点启动：拒绝，不会拉出第二个进程', () => {
  const { runner, spawned } = makeRunner({ exists: (path) => path.endsWith('ComfyUI.exe') })
  runner.start()
  const second = runner.start()
  assert.equal(second.ok, false)
  assert.equal(spawned.length, 1)
})

test('崩溃只自动重试一次：第二次还崩就停在 crashed', () => {
  const { runner, spawned, children, timers } = makeRunner({ exists: (path) => path.endsWith('ComfyUI.exe') })
  runner.start()
  timers.flush(1000)
  assert.equal(runner.status().state, 'running')

  // 第一次崩溃 → retry
  children[0].exit(1)
  assert.equal(runner.status().state, 'crashed')
  assert.equal(runner.status().restartsLeft, 0)
  timers.flush(0)
  assert.equal(spawned.length, 2, '应该重试一次')

  // 第二次崩溃 → 不再拉
  children[1].exit(1)
  timers.flush(2000)
  assert.equal(spawned.length, 2, '绝不能无限重启')
  assert.equal(runner.status().state, 'crashed')
})

test('主动停止：发 SIGTERM、状态是 stopped，随后的 exit 不算崩溃', () => {
  const { runner, children, timers } = makeRunner({ exists: (path) => path.endsWith('ComfyUI.exe') })
  runner.start()
  timers.flush(1000)

  const result = runner.stop()
  assert.equal(result.ok, true)
  assert.equal(runner.status().state, 'stopped')
  assert.deepEqual(children[0].kills, ['SIGTERM'])

  children[0].exit(null, 'SIGTERM')
  assert.equal(runner.status().state, 'stopped', '自己关的不许当崩溃处理')
})

test('应用退出：dispose 一定要收掉子进程，且不再回报状态', () => {
  const statuses: string[] = []
  const timers = manualTimers()
  const child = fakeChild()
  const runner = createComfyRunner({
    exists: (path) => path.endsWith('ComfyUI.exe'),
    spawn: () => child.child,
    writeLog: () => {},
    logName: () => 'x.log',
    onStatus: (status) => statuses.push(status.state),
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: () => {}
  })
  runner.setInstallPath('C:\\ComfyUI')
  runner.start()
  const before = statuses.length

  runner.dispose()
  assert.ok(child.kills.includes('SIGKILL'), '退出时要强杀，别留残留进程')
  assert.equal(statuses.length, before, 'dispose 之后不再回调状态')
})

test('日志文件按天命名，且只给名字不给完整路径', () => {
  assert.equal(runnerLogName(new Date(2026, 9, 21)), 'comfyui-20261021.log')
  const { runner } = makeRunner()
  assert.equal(runner.status().logName, 'comfyui-20261021.log')
  assert.ok(!runner.status().logName?.includes('\\'), '日志名里不许出现路径分隔符')
})

test('启动目标解析：优先 exe，其次便携 bat，认不出就老实说找不到', () => {
  const exe = resolveLaunchTarget('C:\\AI\\ComfyUI', (path) => path.endsWith('ComfyUI.exe'))
  assert.equal(exe.ok, true)
  if (exe.ok) assert.equal(exe.target.name, 'ComfyUI.exe')

  const bat = resolveLaunchTarget('C:\\AI\\ComfyUI', (path) => path.endsWith('run_cpu.bat'))
  assert.equal(bat.ok, true)
  if (bat.ok) assert.equal(bat.target.name, 'run_cpu.bat')

  const nothing = resolveLaunchTarget('C:\\AI\\ComfyUI', () => false)
  assert.equal(nothing.ok, false)

  const noPath = resolveLaunchTarget(null, () => true)
  assert.equal(noPath.ok, false)
})
