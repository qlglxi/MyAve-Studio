/**
 * 出图结果仓库（P5-T03 的第一刀：把出图结果显示在界面里）
 *
 * 为什么不能直接把 ComfyUI 的地址塞给 `<img>`：
 *   · 渲染层的 CSP 只放行本应用的协议，`http://127.0.0.1:8188/view?...` 会被挡；
 *   · ComfyUI 一关，历史就全变成破图；主人要的是"画过的还能回看"。
 * 所以走和背景图/音乐**同一套**公共零件：字节落到 `<userData>/workbench-outputs`，
 * 文件名是内容哈希，渲染层只拿 `myave-output://image/<ref>`，地址由主进程解释。
 *
 * 复用而不是抄一份的理由同 media/store.ts：路径穿越白名单、内容寻址、协议地址形状
 * 这三件都是安全关卡，抄一份就会漂移。
 *
 * 本文件不 import electron（协议挂载在 main/index.ts 里做），所以 `npm test` 能直接钉。
 */
import { existsSync, readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  contentTypeOfFile,
  isStoredMediaFile,
  parseMediaProtocolUrl,
  resolveMediaFile,
  storedFileName
} from '../media/store'
import type { MediaRequestHandler } from '../media/store'
import {
  DEFAULT_IMAGE_MAX_EDGE,
  KEPT_IMAGE_EXTENSIONS,
  MAX_IMAGE_BYTES,
  inspectImageBytes
} from '../backgrounds/image'
import type { WorkbenchImage } from '@shared/workbench'

/** 协议 scheme：`myave-output://image/<ref>` */
export const OUTPUT_SCHEME = 'myave-output'
export const OUTPUT_HOST = 'image'

export interface OutputSaveResult {
  ok: boolean
  image?: WorkbenchImage
  /** 失败原因（写给人看，调用方直接拼进 notice） */
  reason?: string
}

export interface OutputStore {
  directory: string
  /** 收一张图：按字节判格式 → 内容哈希命名 → 落盘。重复的图只存一份。 */
  save: (bytes: Buffer, sourceName: string) => OutputSaveResult
  /** 按标识取字节（协议处理器用；白名单外一律 null） */
  resolve: (ref: string) => { body: Buffer; contentType: string } | null
  /** 已落盘的标识（按修改时间新→旧，给"历史"用） */
  list: () => string[]
  /** 协议请求处理器 */
  handler: MediaRequestHandler
}

/** 标识形状：内容哈希 + 允许的图片扩展名（`isStoredMediaFile` 是唯一判据） */
export function isAllowedOutputRef(ref: string): boolean {
  return isStoredMediaFile(ref, KEPT_IMAGE_EXTENSIONS)
}

export function outputUrl(ref: string): string {
  return `${OUTPUT_SCHEME}://${OUTPUT_HOST}/${encodeURIComponent(ref)}`
}

export function createOutputStore(directory: string): OutputStore {
  try {
    mkdirSync(directory, { recursive: true })
  } catch {
    // 建不出来就让 save 自己失败并回原因，别在这里抛
  }

  function save(bytes: Buffer, sourceName: string): OutputSaveResult {
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) return { ok: false, reason: '空文件' }
    if (bytes.length > MAX_IMAGE_BYTES) {
      return { ok: false, reason: `图太大（${(bytes.length / 1024 / 1024).toFixed(1)} MB，上限 20 MB）` }
    }
    const header = inspectImageBytes(bytes)
    if (!header) return { ok: false, reason: '不是能识别的图片（只认 png / jpg / webp）' }
    if (header.width > DEFAULT_IMAGE_MAX_EDGE || header.height > DEFAULT_IMAGE_MAX_EDGE) {
      return { ok: false, reason: `尺寸太离谱（${header.width}×${header.height}）` }
    }

    const ref = storedFileName(bytes, header.extension)
    const file = resolveMediaFile(directory, ref, isAllowedOutputRef)
    if (file === null) return { ok: false, reason: '文件名不合法（内容哈希算出来的名字被白名单拒了）' }

    try {
      if (!existsSync(file)) writeFileSync(file, bytes)
    } catch (err: unknown) {
      return { ok: false, reason: `写盘失败：${err instanceof Error ? err.message : String(err)}` }
    }

    return {
      ok: true,
      image: {
        url: outputUrl(ref),
        name: sourceName,
        width: header.width,
        height: header.height
      }
    }
  }

  function resolve(ref: string): { body: Buffer; contentType: string } | null {
    const file = resolveMediaFile(directory, ref, isAllowedOutputRef)
    if (file === null) return null
    try {
      if (!existsSync(file)) return null
      return { body: readFileSync(file), contentType: contentTypeOfFile(file) }
    } catch {
      return null
    }
  }

  function list(): string[] {
    try {
      return readdirSync(directory)
        .filter((name) => isAllowedOutputRef(name))
        .sort()
        .reverse()
    } catch {
      return []
    }
  }

  function handler(requestUrl: string): { body: Buffer; contentType: string } | null {
    const ref = parseMediaProtocolUrl(requestUrl, {
      scheme: OUTPUT_SCHEME,
      host: OUTPUT_HOST,
      isAllowedRef: isAllowedOutputRef
    })
    if (ref === null) return null
    return resolve(ref)
  }

  return { directory, save, resolve, list, handler }
}

/** 出图目录（放 userData 下，和 backgrounds / audio 平级） */
export function resolveOutputDirectory(userDataPath: string): string {
  return join(userDataPath, 'workbench-outputs')
}
