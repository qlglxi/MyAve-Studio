/**
 * 全局异常日志（第 7 周「辅助功能」）
 *
 * 三件事：
 *   1. 把主进程 / 渲染层 / 子进程的异常写成一行行日志，落在 `<userData>/logs/app-YYYYMMDD.log`；
 *   2. 按天切文件，启动时清掉超过 7 天的旧日志（别让它无限长）；
 *   3. 同一天里同一类致命错误只弹一次提示框 —— 出错时弹十次比不弹更烦人。
 *
 * 红线：
 *   · 日志内容一律过 `safeText()` 脱敏（密钥、家目录用户名），这条跟 P2-T11 一致；
 *   · 写盘失败**绝不影响应用**：吞掉异常，只往 stderr 丢一行。
 *
 * 为什么单独一个模块：`main/security/log.ts` 只负责「脱敏 + 一行 stdout」，
 * 不碰文件、不管生命周期。落盘与轮转属于另一件事，混在一起两边都不好测。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { safeText } from '@main/security/log'

/** 日志文件前缀与保留天数 */
const FILE_PREFIX = 'app-'
const KEEP_DAYS = 7
/** 单个日志文件上限：超过就停止追加（否则一个死循环能把盘写满） */
const MAX_BYTES = 2 * 1024 * 1024

export interface CrashLogOptions {
  /** 日志目录（主进程算好传进来，本模块不碰 app.getPath） */
  directory: string
  /** 时间源，自检时可注入 */
  now?: () => Date
  keepDays?: number
  maxBytes?: number
}

export interface CrashLogger {
  /** 今天的日志文件绝对路径 */
  filePath: () => string
  /** 写一条；kind 如 uncaughtException / unhandledRejection / renderer / render-gone */
  write: (kind: string, message: string, detail?: string) => void
  /** 读最近 N 行（给「查看日志」用；读不到就返回空数组） */
  tail: (limit?: number) => string[]
  /** 清掉超过保留期的旧日志，返回删掉的文件名 */
  prune: () => string[]
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** 2026-10-27 */
export function dayStamp(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** 2026-10-27 10:30:12.123 */
export function timeStamp(date: Date): string {
  return `${dayStamp(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${String(
    date.getMilliseconds()
  ).padStart(3, '0')}`
}

/** 一行日志的固定形状：`[时间] [类别] 正文` 之后可跟缩进过的堆栈 */
export function formatEntry(kind: string, message: string, detail: string | undefined, date: Date): string {
  const head = `[${timeStamp(date)}] [${kind}] ${safeText(message).replace(/\s+$/, '')}`
  if (!detail || detail.trim() === '') return `${head}\n`
  const body = safeText(detail)
    .split(/\r?\n/)
    .map((line) => `    ${line}`)
    .join('\n')
  return `${head}\n${body}\n`
}

export function createCrashLogger(options: CrashLogOptions): CrashLogger {
  const directory = options.directory
  const now = options.now ?? (() => new Date())
  const keepDays = options.keepDays ?? KEEP_DAYS
  const maxBytes = options.maxBytes ?? MAX_BYTES

  const ensureDir = (): void => {
    try {
      if (!existsSync(directory)) mkdirSync(directory, { recursive: true })
    } catch {
      // 目录建不出来就只能放弃落盘，不能把应用拖死
    }
  }

  const fileFor = (date: Date): string => join(directory, `${FILE_PREFIX}${dayStamp(date).replace(/-/g, '')}.log`)

  return {
    filePath: () => fileFor(now()),

    write: (kind, message, detail) => {
      try {
        ensureDir()
        const date = now()
        const file = fileFor(date)
        // 上限保护：文件已经很大就不再追加（日志是给人看的，不是审计账本）
        if (existsSync(file) && statSync(file).size > maxBytes) return
        appendFileSync(file, formatEntry(kind, message, detail, date), 'utf8')
      } catch {
        process.stderr.write(`[diag] 日志写不进去：${safeText(message).slice(0, 200)}\n`)
      }
    },

    tail: (limit = 80) => {
      try {
        const file = fileFor(now())
        if (!existsSync(file)) return []
        const text = readFileSync(file, 'utf8')
        const lines = text.split(/\r?\n/).filter((line) => line !== '')
        return lines.slice(-Math.max(1, limit))
      } catch {
        return []
      }
    },

    prune: () => {
      const removed: string[] = []
      try {
        if (!existsSync(directory)) return removed
        const cutoff = now().getTime() - keepDays * 24 * 60 * 60 * 1000
        for (const name of readdirSync(directory)) {
          if (!name.startsWith(FILE_PREFIX) || !name.endsWith('.log')) continue
          const full = join(directory, name)
          try {
            if (statSync(full).mtimeMs < cutoff) {
              unlinkSync(full)
              removed.push(name)
            }
          } catch {
            // 单个文件删不掉不影响其它文件
          }
        }
      } catch {
        // 目录读不了就算了
      }
      return removed
    }
  }
}

/**
 * 挂主进程级别的兜底：未捕获异常、未处理的 Promise 拒绝。
 * 返回卸载函数（自检与热重载要用）。
 *
 * `onFatal` 只会在**同一天同类错误**第一次触发时被调用一次：弹窗由壳层决定怎么弹。
 */
export function installProcessCrashHandlers(
  logger: CrashLogger,
  hooks: { onFatal?: (summary: string) => void; stdout?: (line: string) => void } = {}
): () => void {
  const announced = new Set<string>()
  const out = hooks.stdout ?? ((line: string) => process.stdout.write(line))

  const handle = (kind: string, err: unknown): void => {
    const detail = err instanceof Error ? (err.stack ?? err.message) : String(err)
    const message = err instanceof Error ? err.message : String(err)
    logger.write(kind, message, detail)
    out(`CRASH ${kind} ${safeText(message).slice(0, 200)}\n`)
    if (!announced.has(kind)) {
      announced.add(kind)
      hooks.onFatal?.(safeText(message).slice(0, 300))
    }
  }

  const onException = (err: unknown): void => handle('uncaughtException', err)
  const onRejection = (reason: unknown): void => handle('unhandledRejection', reason)

  process.on('uncaughtException', onException)
  process.on('unhandledRejection', onRejection)
  return () => {
    process.off('uncaughtException', onException)
    process.off('unhandledRejection', onRejection)
  }
}
