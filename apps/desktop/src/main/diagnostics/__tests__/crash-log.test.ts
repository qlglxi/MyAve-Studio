import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createCrashLogger, dayStamp, formatEntry, timeStamp } from '../crash-log'

/**
 * 全局异常日志自检（第 7 周辅助功能）。
 *
 * 钉住四件事：
 *   1. 一行日志的形状稳定（时间 + 类别 + 正文，堆栈缩进）；
 *   2. 写进去的东西必须**脱敏**（不能把用户名泄露出去）；
 *   3. 按天分文件，超过保留期的旧文件启动时被清掉；
 *   4. 单个文件超过上限就不再追加 —— 死循环报错不能把盘写满。
 */

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'myave-crashlog-'))
}

test('时间戳与文件名字的形状：补零、可排序', () => {
  const date = new Date(2026, 9, 27, 8, 5, 3, 7)
  assert.equal(dayStamp(date), '2026-10-27')
  assert.equal(timeStamp(date), '2026-10-27 08:05:03.007')
})

test('一条日志：头一行是 [时间] [类别] 正文，堆栈缩进四格', () => {
  const date = new Date(2026, 9, 27, 10, 30, 12, 123)
  const line = formatEntry('uncaughtException', '窗口还没建就崩了', 'Error: 窗口还没建就崩了\n    at main.ts:12', date)
  const rows = line.trimEnd().split('\n')
  assert.equal(rows[0], '[2026-10-27 10:30:12.123] [uncaughtException] 窗口还没建就崩了')
  assert.equal(rows[1], '    Error: 窗口还没建就崩了')
  assert.equal(rows[2], '        at main.ts:12')
})

test('写日志时脱敏：家目录用户名不能出现在文件里', () => {
  const dir = tempDir()
  const now = new Date(2026, 9, 27, 9, 0, 0)
  const logger = createCrashLogger({ directory: dir, now: () => now })
  logger.write('renderer', '读取 C:\\Users\\曦曦\\Desktop\\a.docx 失败')
  const text = readFileSync(logger.filePath(), 'utf8')
  assert.equal(text.includes('曦曦'), false, '日志里不许出现用户名')
  assert.ok(text.includes('<用户>'), '要留下打码痕迹')
  assert.ok(text.includes('读取'), '正文不能整句被吃掉')
})

test('按天分文件：不同日期写进不同文件', () => {
  const dir = tempDir()
  let clock = new Date(2026, 9, 26, 23, 59, 0)
  const logger = createCrashLogger({ directory: dir, now: () => clock })
  logger.write('fatal', '前一天')
  clock = new Date(2026, 9, 27, 0, 1, 0)
  logger.write('fatal', '后一天')
  assert.ok(existsSync(join(dir, 'app-20261026.log')))
  assert.ok(existsSync(join(dir, 'app-20261027.log')))
  assert.ok(readFileSync(join(dir, 'app-20261026.log'), 'utf8').includes('前一天'))
})

test('旧日志按保留期清理，今天的日志不动', () => {
  const dir = tempDir()
  const now = new Date(2026, 9, 27, 12, 0, 0)
  const logger = createCrashLogger({ directory: dir, now: () => now, keepDays: 7 })

  const old = join(dir, 'app-20261001.log')
  writeFileSync(old, 'old\n', 'utf8')
  const tenDaysAgo = new Date(2026, 9, 17)
  utimesSync(old, tenDaysAgo, tenDaysAgo)

  const fresh = join(dir, 'app-20261027.log')
  writeFileSync(fresh, 'fresh\n', 'utf8')

  const removed = logger.prune()
  assert.deepEqual(removed, ['app-20261001.log'])
  assert.equal(existsSync(old), false)
  assert.equal(existsSync(fresh), true)
})

test('文件超过上限就不再追加（防止死循环把盘写满）', () => {
  const dir = tempDir()
  const now = new Date(2026, 9, 27, 12, 0, 0)
  const logger = createCrashLogger({ directory: dir, now: () => now, maxBytes: 200 })
  logger.write('fatal', '第一条')
  const before = readFileSync(logger.filePath(), 'utf8').length
  for (let i = 0; i < 50; i += 1) logger.write('fatal', `刷屏第 ${i} 条 —— 这条很长很长很长很长很长很长很长`)
  const after = readFileSync(logger.filePath(), 'utf8').length
  assert.ok(after <= 400, `超过上限后不该继续增长：${before} -> ${after}`)
})

test('目录不存在时自己建出来（打包后首次运行会碰到）', () => {
  const dir = join(tempDir(), 'logs', 'nested')
  const logger = createCrashLogger({ directory: dir, now: () => new Date(2026, 9, 27) })
  logger.write('info', '第一次运行')
  assert.equal(existsSync(logger.filePath()), true)
})
