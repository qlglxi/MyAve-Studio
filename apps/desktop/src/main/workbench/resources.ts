/**
 * 资源目录探测（P5-T06 剩余）
 *
 * 只做"告诉主人东西该放哪、现在有没有"：
 *   · 从 ComfyUI 安装目录推出 `models` 与 `user/default/workflows` 两个常见落点；
 *   · 各看一眼在不在、里面有几个文件（**只看一层，不递归**，别去扫人家的整个盘）；
 *   · 一条铁律写进文案：**模型不随包分发，要自己下载**。
 *
 * 本文件不 import electron：`exists` / `count` 注入，单测喂假目录。
 */
import { readdirSync } from 'node:fs'
import { resourceDirectoryOf } from '@shared/workbench'
import type { ResourceDirectory, WorkbenchResources } from '@shared/workbench'

export interface ResourceProbeDeps {
  exists: (path: string) => boolean
  /** 数一层里的文件数（目录不算）；读不到就返回 null */
  count: (path: string) => number | null
}

/** 默认实现：真读盘，只 readdir 一层 */
export const defaultResourceDeps: ResourceProbeDeps = {
  exists: (path) => {
    try {
      // 用 readdir 顺手证明"是个目录"；不是目录会抛
      readdirSync(path)
      return true
    } catch {
      return false
    }
  },
  count: (path) => {
    try {
      return readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isFile()).length
    } catch {
      return null
    }
  }
}

function probeOne(path: string | null, deps: ResourceProbeDeps): ResourceDirectory | null {
  if (path === null) return null
  const exists = deps.exists(path)
  return { path, exists, fileCount: exists ? deps.count(path) : null }
}

export function probeResources(installPath: string | null, deps: ResourceProbeDeps = defaultResourceDeps): WorkbenchResources {
  const models = probeOne(resourceDirectoryOf(installPath, 'models'), deps)
  const workflows = probeOne(resourceDirectoryOf(installPath, 'workflows'), deps)

  const lines: string[] = []
  if (installPath === null) {
    lines.push('还没找到 ComfyUI 的安装目录，所以路径推断不出来 —— 先用上面的「重新检测」确认它装在哪。')
  } else {
    lines.push(`安装目录：${installPath}`)
  }

  if (models === null) {
    lines.push('模型目录：不知道在哪（没有安装目录）。')
  } else if (!models.exists) {
    lines.push(`模型目录不存在：${models.path} —— 如果你用的是便携版，模型可能在别的子目录下，以 ComfyUI 自己的路径为准。`)
  } else {
    lines.push(`模型目录：${models.path}（里面有 ${models.fileCount ?? 0} 个文件）`)
  }

  if (workflows === null) {
    lines.push('工作流目录：不知道在哪（没有安装目录）。')
  } else if (!workflows.exists) {
    lines.push(`工作流目录不存在：${workflows.path} —— 在 ComfyUI 里存过一次工作流之后它才会出现。`)
  } else {
    lines.push(`工作流目录：${workflows.path}（里面有 ${workflows.fileCount ?? 0} 个文件）`)
  }

  lines.push('模型权重不随本软件分发：需要什么模型，请在 ComfyUI 里自己下载并放进上面的模型目录。')
  return { installPath, models, workflows, lines }
}
