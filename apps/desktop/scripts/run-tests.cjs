/**
 * 单元自检总runner（不启窗口、不出网）
 *
 * 收集 `src/main/**\/__tests__/*.test.ts` → esbuild 各打一份到 out/tests/ → 用普通 node 逐个跑。
 *
 * 为什么走 esbuild：本仓已有 esbuild（vite 的依赖），不必为测试再装运行时；
 * 而且被这些测试覆盖的模块（网关层、路径解析）刻意不 import electron，
 * 所以不受 better-sqlite3 那个 Electron ABI 的牵连。
 *
 * 用法：
 *   node scripts/run-tests.cjs             # 跑全部
 *   node scripts/run-tests.cjs gateway     # 只跑文件名含 gateway 的
 */
const { spawnSync } = require('node:child_process')
const { mkdirSync, readdirSync, statSync, existsSync } = require('node:fs')
const { join, resolve, relative } = require('node:path')
const esbuild = require('esbuild')

const desktop = resolve(__dirname, '..')
const srcRoot = join(desktop, 'src')
const outDir = join(desktop, 'out', 'tests')
const filter = process.argv[2] ?? ''

/** 找出 src 下所有 __tests__/*.test.ts */
function collect(dir, found = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === '__tests__') {
        for (const file of readdirSync(full)) {
          if (file.endsWith('.test.ts')) found.push(join(full, file))
        }
      } else if (entry !== 'node_modules') {
        collect(full, found)
      }
    }
  }
  return found
}

if (!existsSync(srcRoot)) {
  console.error('找不到 src 目录：' + srcRoot)
  process.exit(2)
}

const entries = collect(srcRoot)
  .filter((f) => (filter ? f.includes(filter) : true))
  .sort()

if (entries.length === 0) {
  console.error(filter ? `没有匹配 "${filter}" 的自检文件` : '没有找到任何自检文件')
  process.exit(2)
}

mkdirSync(outDir, { recursive: true })

let failed = 0
for (const entry of entries) {
  const name = relative(srcRoot, entry).replace(/[\\/]/g, '_').replace(/\.ts$/, '.cjs')
  const outFile = join(outDir, name)
  esbuild.buildSync({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: outFile,
    sourcemap: 'inline',
    logLevel: 'warning',
    // 工程里用 @shared/@main/@renderer 别名（见 tsconfig.*.json 的 paths）；
    // esbuild 不认识 tsconfig 的 paths，这里按同一份映射告诉它。
    alias: {
      '@shared': join(srcRoot, 'shared'),
      '@main': join(srcRoot, 'main'),
      '@renderer': join(srcRoot, 'renderer', 'src')
    }
  })

  console.log(`\n=== ${relative(desktop, entry)} ===`)
  const run = spawnSync(process.execPath, [outFile], {
    stdio: 'inherit',
    env: {
      ...process.env,
      // 打包后 __dirname 指向 out/tests，源码目录只能由跑测试的人告诉它
      MYAVE_MAIN_SRC: join(desktop, 'src', 'main'),
      MYAVE_GATEWAY_SRC: join(desktop, 'src', 'main', 'gateway')
    }
  })
  if (run.status !== 0) failed += 1
}

if (failed > 0) {
  console.error(`\n自检失败：${failed}/${entries.length} 个文件没过`)
  process.exit(1)
}
console.log(`\n自检通过：${entries.length}/${entries.length} 个文件全绿`)
