/**
 * 打包外壳（给 npm run dist / dist:dir 用）
 *
 * 为什么需要它：这块 exFAT 移动盘上，electron-builder 收尾要把
 * `release\win-unpacked.tmp` 换名成 `release\win-unpacked`，
 * 实测收尾换名有时会报：
 *   EPERM: operation not permitted, rename '...win-unpacked.tmp' -> '...win-unpacked'
 * 随后手动换名成功；已确认失败可恢复，具体持有句柄的进程尚未确认。
 *
 * 所以这层壳只做两件正事：
 *   1. 打包前把上次的 `release/win-unpacked` 与 `.tmp` 清干净（带重试），
 *      免得残留目录把换名挡住；
 *   2. 遇到 EPERM 换名失败就等一下重跑（默认最多 3 次），别让主人手点第二遍。
 *
 * 用法：node scripts/package-app.cjs [--dir] [--installer]
 *   （不带参数出免安装目录；--installer 出安装包）
 */
const { spawnSync } = require('node:child_process')
const { existsSync, rmSync } = require('node:fs')
const { join, resolve } = require('node:path')

const APP_DIR = resolve(__dirname, '..')
const RELEASE_DIR = join(APP_DIR, 'release')
const STALE_TARGETS = ['win-unpacked', 'win-unpacked.tmp']
const MAX_ATTEMPTS = 3
const RETRY_DELAY_MS = 3000

const args = process.argv.slice(2)
const builderArgs = ['electron-builder', '--config', 'electron-builder.yml']
if (!args.includes('--installer')) builderArgs.push('--dir')

const sleepSync = (ms) => {
  // 同步等待：本脚本本来就是一次性的命令行工具，不需要异步编排
  const arr = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(arr, 0, 0, ms)
}

/** 清掉上次产物；让开句柄需要一点时间，所以带重试 */
function cleanStale() {
  for (const name of STALE_TARGETS) {
    const target = join(RELEASE_DIR, name)
    if (!existsSync(target)) continue
    let lastErr = null
    for (let i = 1; i <= 4; i += 1) {
      try {
        rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 })
        lastErr = null
        break
      } catch (err) {
        lastErr = err
        sleepSync(500 * i)
      }
    }
    if (lastErr) {
      console.error(`[pack] 清不掉旧产物 ${target}：${lastErr.message}`)
      console.error('[pack] 多半是上次的应用还在跑 —— 关掉 MyAve Studio 再试')
      process.exit(2)
    }
    console.log(`[pack] 已清掉旧产物 ${name}`)
  }
}

function runBuilder() {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  return spawnSync(npm, ['exec', '--', ...builderArgs], {
    cwd: APP_DIR,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  })
}

let attempt = 0
while (attempt < MAX_ATTEMPTS) {
  attempt += 1
  cleanStale()
  console.log(`[pack] 第 ${attempt}/${MAX_ATTEMPTS} 次打包：electron-builder ${builderArgs.slice(1).join(' ')}`)
  const result = runBuilder()
  if (result.status === 0) {
    console.log(`[pack] 打包完成（第 ${attempt} 次）`)
    process.exit(0)
  }
  if (attempt < MAX_ATTEMPTS) {
    console.warn(`[pack] 第 ${attempt} 次失败（exit=${result.status}）；${RETRY_DELAY_MS / 1000}s 后重试`)
    sleepSync(RETRY_DELAY_MS)
  } else {
    console.error(`[pack] 连续 ${MAX_ATTEMPTS} 次失败，放弃`)
    process.exit(result.status === null ? 1 : result.status)
  }
}
