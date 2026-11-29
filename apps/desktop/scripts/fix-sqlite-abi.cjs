/**
 * better-sqlite3 二进制对 Electron ABI 归位（P2-T02 实测踩到的坑）
 *
 * 症状：
 *   `npm install better-sqlite3` 之后，`npm run build` 没问题，但一跑 electron 就报
 *     The module '...\better_sqlite3.node' was compiled against a different Node.js version using
 *     NODE_MODULE_VERSION 127. This version of Node.js requires NODE_MODULE_VERSION 130.
 *   即：npm 装的是 **Node 22 的 ABI（127）** 预编译包，而 Electron 33 用的是 **ABI 130**。
 *
 * 为什么会这样：
 *   better-sqlite3 的 install 脚本是 `prebuild-install || node-gyp rebuild --release`。
 *   `prebuild-install` 默认按**当前 Node 运行时**去 GitHub Releases 找包，找不到才编译。
 *   所以要拿 Electron 那份，必须显式给 `--runtime=electron --target=<electron 版本>`。
 *
 * 这个脚本干的就是这件事：读本地 electron 版本 -> 让 prebuild-install 拉对应预编译包。
 * 从 GitHub 拿（`github.com/WiseLibs/better-sqlite3/releases`），不走 npm registry；
 * 实测 ~2 秒，不用编译器、不用 rebuild 整个模块。
 *
 * 跑法（盘符会变，按本机实际取；也可以直接 npm run fix-abi）：
 *   cd <工作区>\apps\desktop
 *   & '<盘符>:\toolchain\node\node.exe' scripts\fix-sqlite-abi.cjs
 * 也可以在 npm 里挂 postinstall（package.json 已挂）。
 *
 * 注意：换 Electron 大版本（33 -> 3x）之后要再跑一次，因为 ABI 变了。
 */
const { existsSync, readFileSync, statSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { spawnSync } = require('node:child_process')

const appDir = resolve(__dirname, '..')
const moduleDir = join(appDir, 'node_modules', 'better-sqlite3')
const binary = join(moduleDir, 'build', 'Release', 'better_sqlite3.node')

function electronVersion() {
  try {
    return JSON.parse(readFileSync(join(appDir, 'node_modules', 'electron', 'package.json'), 'utf8')).version
  } catch {
    return null
  }
}

const target = process.env.MYAVE_ELECTRON_TARGET || electronVersion()
if (!target) {
  console.error('[fix-sqlite-abi] 读不到 electron 版本，先在 apps/desktop 下 npm install electron')
  process.exit(1)
}

if (!existsSync(moduleDir)) {
  console.error('[fix-sqlite-abi] 没装 better-sqlite3，先 npm install')
  process.exit(1)
}

const prebuildInstall = join(appDir, 'node_modules', 'prebuild-install', 'bin.js')
if (!existsSync(prebuildInstall)) {
  console.error('[fix-sqlite-abi] 找不到 prebuild-install/bin.js，改用：')
  console.error('  npx @electron/rebuild -f -w better-sqlite3')
  process.exit(1)
}

console.log(`[fix-sqlite-abi] better-sqlite3 -> electron ${target}（ABI 由 prebuild-install 决定）`)
const result = spawnSync(
  process.execPath,
  [prebuildInstall, '--runtime=electron', `--target=${target}`, '--verbose'],
  { cwd: moduleDir, stdio: 'inherit' }
)

if (result.status !== 0) {
  console.error('[fix-sqlite-abi] 预编译包没装上。手工兜底（要 MSVC 编译环境，很慢）：')
  console.error('  npx @electron/rebuild -f -w better-sqlite3')
  process.exit(result.status ?? 1)
}

const info = statSync(binary)
console.log(`[fix-sqlite-abi] 完成：${binary}（${info.size} 字节，${info.mtime.toISOString()}）`)
console.log('[fix-sqlite-abi] 提醒：这份二进制只认 Electron 的 ABI，纯 node.exe 加载不了（反向也一样）。')
