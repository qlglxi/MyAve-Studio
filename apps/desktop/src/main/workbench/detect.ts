/**
 * 本机 ComfyUI 安装探测（P5-T01 step 2）
 *
 * 为什么要单独探测"装没装"：光连不上 127.0.0.1:8188 只能说明**没在跑**，
 * 不能说明**没装**。把这两件事混为一谈，界面就会对装了但没启动的人说"你没装" —— 那是假话。
 *
 * 探测手段只有两种，都很朴素：
 *   1. 常见安装目录里找可执行文件（ComfyUI Desktop 装在 LOCALAPPDATA\Programs 下）；
 *   2. 环境变量/用户目录里的典型痕迹。
 * **不读注册表**：注册表键名各版本会变，读错了反而更误导；目录探测错了最多是"没识别到"，
 * 而界面在这种情况下说"没装/没找到"，主人点一下「重新检测」或手动开服务就行。
 *
 * 本文件不 import electron：`exists` 可注入，单元自检直接喂假目录树。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export interface InstallProbeOptions {
  /** 环境变量（默认 process.env；自检可注入） */
  env?: NodeJS.ProcessEnv
  /** 判存在（默认 fs.existsSync；自检可注入） */
  exists?: (path: string) => boolean
  /** 平台（默认当前平台；自检可注入） */
  platform?: NodeJS.Platform
}

export interface InstallProbeResult {
  /** 找到了就算装过 */
  installed: boolean
  /** 第一个命中的路径（找不到就 null） */
  path: string | null
  /** 实际检查过哪些路径（界面/日志用，便于主人核对） */
  checked: string[]
}

/**
 * 候选路径：按"最可能 → 最不可能"排。
 * 这些是 ComfyUI Desktop（官方 electron 版）与便携版的常见落点，不是穷举。
 */
export function candidateInstallPaths(options: InstallProbeOptions = {}): string[] {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const candidates: string[] = []

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA ?? ''
    const programFiles = env.ProgramFiles ?? 'C:\\Program Files'
    const programFilesX86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
    if (localAppData) {
      candidates.push(join(localAppData, 'Programs', '@comfyorgcomfyui-electron'))
      candidates.push(join(localAppData, 'Programs', 'ComfyUI'))
      candidates.push(join(localAppData, 'ComfyUI'))
    }
    candidates.push(join(programFiles, 'ComfyUI'))
    candidates.push(join(programFilesX86, 'ComfyUI'))
  } else if (platform === 'darwin') {
    candidates.push('/Applications/ComfyUI.app')
    candidates.push(join(env.HOME ?? '', 'Applications', 'ComfyUI.app'))
  } else {
    candidates.push(join(env.HOME ?? '', 'ComfyUI'))
    candidates.push('/opt/ComfyUI')
    candidates.push('/usr/local/ComfyUI')
  }

  return candidates.filter((path) => path !== '')
}

/**
 * 探一次"装没装"。
 * 只看目录/文件存不存在，不执行任何东西、不联网 —— 所以很快，可以在启动路径上跑。
 */
export function detectComfyUiInstallation(options: InstallProbeOptions = {}): InstallProbeResult {
  const exists = options.exists ?? existsSync
  const checked: string[] = []
  for (const candidate of candidateInstallPaths(options)) {
    checked.push(candidate)
    try {
      if (exists(candidate)) return { installed: true, path: candidate, checked }
    } catch {
      // 权限不足之类：跳过这个候选，继续看下一个
    }
  }
  return { installed: false, path: null, checked }
}
