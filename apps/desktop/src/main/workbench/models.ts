/**
 * 本机 checkpoint 清单（工作流设计要用）
 *
 * 两路来源，优先级从高到低：
 *   1. **内核自己报的**（`/object_info/CheckpointLoaderSimple`）—— 最准，
 *      因为它已经把 `checkpoints` 下的子目录拼进名字里了（`SDXL/base.safetensors`）；
 *   2. **自己扫 `<安装目录>/models/checkpoints`** —— ComfyUI 没启动时的退路。
 *
 * 只扫一层 + 一层子目录，不递归整块盘；最多 300 条。扫不到就说清是"没有目录"
 * 还是"目录在但没有模型文件"，这两种情况的下一步动作完全不同。
 *
 * 本文件只 import `node:fs`，不碰 electron；`list` 注入，单测喂假目录。
 */
import { readdirSync } from 'node:fs'

import { filterCheckpointFiles, resourceDirectoryOf } from '@shared/workbench'
import type { CheckpointListResult } from '@shared/workbench'

export interface ModelScanDeps {
  /** 列一层目录（名字带子目录前缀也可以）；读不到返回 null */
  list: (directory: string) => string[] | null
}

export const defaultModelScanDeps: ModelScanDeps = {
  list: (directory) => {
    try {
      const entries = readdirSync(directory, { withFileTypes: true })
      const names: string[] = []
      for (const entry of entries) {
        if (entry.isFile()) {
          names.push(entry.name)
          continue
        }
        // ComfyUI 允许在 checkpoints 下再分一层子目录；只下探一层，不递归
        if (entry.isDirectory()) {
          try {
            for (const child of readdirSync(`${directory}/${entry.name}`, { withFileTypes: true })) {
              if (child.isFile()) names.push(`${entry.name}/${child.name}`)
            }
          } catch {
            // 单个子目录读不了就跳过，不影响别的
          }
        }
      }
      return names
    } catch {
      return null
    }
  }
}

/** `models/checkpoints` 的路径（`resourceDirectoryOf` 给的是 `models`，这里再下一级） */
export function checkpointsDirectoryOf(installPath: string | null): string | null {
  const models = resourceDirectoryOf(installPath, 'models')
  if (models === null) return null
  const sep = models.includes('\\') ? '\\' : '/'
  return `${models}${sep}checkpoints`
}

/**
 * 扫目录拿清单。
 * 返回 `found=false` 表示目录本身不在（便携版 / 安装目录没找对），
 * `found=true` 但 files 为空表示目录在、里面没有模型 —— 这两种要分开告诉用户。
 */
export function scanCheckpointDirectory(
  installPath: string | null,
  deps: ModelScanDeps = defaultModelScanDeps
): { files: string[]; directory: string | null; found: boolean } {
  const directory = checkpointsDirectoryOf(installPath)
  if (directory === null) return { files: [], directory: null, found: false }
  const names = deps.list(directory)
  if (names === null) return { files: [], directory, found: false }
  return { files: filterCheckpointFiles(names), directory, found: true }
}

/**
 * 把两路来源合成一个结论（IPC 的返回形状）。
 *
 * `kernelFiles` 为 null 表示"内核没给"（没启动 / 老版本不吃这个路径 / 解析不出来），
 * 不是"内核说没有模型"。真正的空清单也是一种有效答案，不能被当成失败。
 */
export function mergeCheckpointSources(
  kernelFiles: string[] | null,
  scan: { files: string[]; directory: string | null; found: boolean }
): CheckpointListResult {
  if (kernelFiles !== null && kernelFiles.length > 0) {
    return {
      files: kernelFiles,
      source: 'kernel',
      directory: null,
      note: null
    }
  }
  if (scan.files.length > 0) {
    return {
      files: scan.files,
      source: 'directory',
      directory: scan.directory,
      note: '这份清单是直接读模型目录得到的；ComfyUI 启动后再刷新一次会更准（内核知道子目录的写法）。'
    }
  }
  if (scan.found) {
    return {
      files: [],
      source: 'none',
      directory: scan.directory,
      note: `模型目录在，但里面没有可用的模型文件：${scan.directory}。先把 .safetensors 放进去，再点刷新。`
    }
  }
  return {
    files: [],
    source: 'none',
    directory: scan.directory,
    note:
      scan.directory === null
        ? '还不知道 ComfyUI 装在哪，所以模型清单拿不到。先在上面点「重新检测」；也可以直接把模型文件名手填进去。'
        : `找不到模型目录：${scan.directory}。可以用下面的输入框手填文件名（要和 ComfyUI 里显示的一模一样）。`
  }
}
