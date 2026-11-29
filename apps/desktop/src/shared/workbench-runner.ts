/**
 * ComfyUI 进程管理（P5-T07）的界面契约。
 *
 * 这一层只做"壳侧启停"，**不含内置内核**：拉起的永远是主人在本机装的 ComfyUI，
 * 与 P5-T01 的"探测安装"用的是同一份候选路径。找不到可执行文件时如实说 `unsupported`，
 * 不假装能拉起、不偷偷下载。
 *
 * 硬约束（对应任务书 forbidden）：
 *   · 崩溃只自动重试**一次**，不搞无限重启；
 *   · 应用退出时一定要收掉子进程，不留残留进程吊住退出；
 *   · 渲染层只能表达「启动 / 停止 / 打开日志」，说不出命令行、参数、路径。
 *
 * 本文件不碰 fs / child_process / electron，单元自检可直接调。
 */

/** 进程的六种状态（idle 只出现在"还没试过"） */
export type RunnerState = 'idle' | 'starting' | 'running' | 'stopped' | 'crashed' | 'unsupported'

/** 每种状态给界面的一句话；`canStart` 决定按钮亮不亮 */
export const RUNNER_STATE_TEXT: Record<RunnerState, { title: string; hint: string; canStart: boolean }> = {
  idle: {
    title: '还没试过启动',
    hint: '点「启动 ComfyUI」试试；没装的话先去装官方桌面版。',
    canStart: true
  },
  starting: {
    title: '正在启动',
    hint: '已经拉起进程，等它把服务端口打开（通常十几秒）。',
    canStart: false
  },
  running: {
    title: '已由本应用启动',
    hint: '退出应用时会一并关掉它；也可以点「停止」手动收掉。',
    canStart: false
  },
  stopped: {
    title: '没在跑',
    hint: '可以点「启动 ComfyUI」，或者你自己在外面开它。',
    canStart: true
  },
  crashed: {
    title: '它自己退出了',
    hint: '自动重试只给一次，已经用掉了。看日志找原因，或点「启动 ComfyUI」重来。',
    canStart: true
  },
  unsupported: {
    title: '找不到能拉起的可执行文件',
    hint: '软件没在安装目录里找到 ComfyUI.exe / run_*.bat。请手动启动 ComfyUI，或用上面的「重新检测」确认它在跑。',
    canStart: false
  }
}

/** 一次状态快照（过 IPC 的扁平形状） */
export interface RunnerStatus {
  state: RunnerState
  /** 给人看的一句话（主进程写好，界面直接用） */
  detail: string
  /** 拉起的可执行文件名（只给文件名，不给完整路径） */
  commandName: string | null
  /** 日志文件名（只给名字；打开动作由主进程做） */
  logName: string | null
  /** 自动重试还剩几次（崩溃后只试一次，所以只可能是 0 或 1） */
  restartsLeft: number
  /** 这次是不是"随应用启动"拉起的 */
  autoStarted: boolean
}

/** 启动动作的结论 */
export type RunnerStartResult = { ok: true; status: RunnerStatus } | { ok: false; error: string }

/** 找到的启动目标 */
export interface LaunchTarget {
  /** 可执行文件或脚本的绝对路径 */
  cwd?: string
  command: string
  /** 传给它的参数（目前只有 .bat 需要 shell 处理，参数为空） */
  args: string[]
  /** 只是给人看的名字 */
  name: string
}

/**
 * 在安装目录里找"能拉起 ComfyUI"的东西。
 *
 * 顺序是有讲究的：桌面版 exe 最可靠（自己管环境）；然后是便携版的 .bat；
 * `main.py` 放最后 —— 它要有 Python 环境，spawn 出去大概率瞬间退出，所以**不认**。
 *
 * @param installPath 探测到的安装目录（P5-T01 的 detectComfyUiInstallation 给的）
 * @param exists 判存在（默认外部注入，自检喂假目录）
 */
export function resolveLaunchTarget(
  installPath: string | null,
  exists: (path: string) => boolean
): { ok: true; target: LaunchTarget } | { ok: false; reason: string } {
  if (installPath === null || installPath.trim() === '') {
    return { ok: false, reason: '没找到 ComfyUI 的安装目录（先用上面的「重新检测」确认装在哪）' }
  }
  const base = installPath.replace(/[\\/]+$/, '')
  const sep = base.includes('\\') ? '\\' : '/'
  const join = (name: string): string => `${base}${sep}${name}`

  const candidates: Array<{ name: string; args: string[] }> = [
    { name: 'ComfyUI.exe', args: [] },
    { name: 'run_nvidia_gpu.bat', args: [] },
    { name: 'run_cpu.bat', args: [] },
    { name: 'run_amd_gpu.bat', args: [] }
  ]

  for (const candidate of candidates) {
    const path = join(candidate.name)
    try {
      if (exists(path)) return { ok: true, target: { command: path, args: candidate.args, name: candidate.name } }
    } catch {
      // 权限不足之类：跳过这个候选
    }
  }
  return {
    ok: false,
    reason: `在 ${base} 里没找到 ComfyUI.exe 或 run_*.bat —— 这个目录可能是源码版或便携目录，请手动启动`
  }
}

/** 日志文件名的固定写法（同一天一个文件，便于主人翻） */
export function runnerLogName(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `comfyui-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}.log`
}
