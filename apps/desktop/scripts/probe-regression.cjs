const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const desktop = path.resolve(__dirname, '..')
const packageJson = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8'))

// 语法自检：探针 / 夹具脚本本身别写坏。
// 媒体与联动那三个（P2-T06/T07/T08 加的）跑起来要真起 electron（比较慢），
// 所以这条"回归"只做零成本的 --check + 检查 npm script 有没有配齐。
const scripts = [
  'pet-probe.cjs',
  'backgrounds-probe.cjs',
  'backgrounds-probe-fixtures.cjs',
  'audio-probe.cjs',
  'linkage-probe.cjs',
  'custom-theme-probe.cjs',
  'capture-manual-shots.cjs',
  'run-tests.cjs'
]
for (const name of scripts) {
  const file = path.join(desktop, 'scripts', name)
  if (!fs.existsSync(file)) {
    console.error('找不到脚本：' + name)
    process.exit(1)
  }
  const syntax = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (syntax.status !== 0) {
    console.error(name + ' syntax check failed')
    console.error(syntax.stderr || syntax.stdout)
    process.exit(1)
  }
}

// 每个探针都要在 package.json 里有对应的 npm script（不然"怎么跑"就散在文档里了）
for (const scriptName of ['probe:db', 'probe:backgrounds', 'probe:audio', 'probe:linkage', 'probe:custom-theme']) {
  if (!packageJson.scripts || !packageJson.scripts[scriptName]) {
    console.error('package.json 缺少脚本：' + scriptName)
    process.exit(1)
  }
}

const dbScript = packageJson.scripts['probe:db']
if (!/fk-probe\.cjs\s+/.test(dbScript)) {
  console.error('probe:db script does not invoke fk-probe.cjs with a path')
  process.exit(1)
}
const pathArg = dbScript.match(/fk-probe\.cjs\s+(.+)$/)?.[1]?.trim()
if (!pathArg || path.isAbsolute(pathArg)) {
  console.error('probe:db should use a repository-relative temporary database path')
  process.exit(1)
}
const resolvedDir = path.resolve(desktop, path.dirname(pathArg))
if (!fs.existsSync(resolvedDir)) {
  console.error(`probe:db temporary database directory does not exist: ${resolvedDir}`)
  process.exit(1)
}

console.log('PROBE_REGRESSION_OK')
