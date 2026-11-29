/**
 * 壳层 · 数据路径解析自检（打包前置三件事里最容易被想当然的那件）
 *
 * 为什么值得单独测：**打包版和开发版走的是两条完全不同的路径**，
 * 而打包版跑不起来往往就是因为这里没对上（schema.sql 不在 resources、库写到只读目录……）。
 * 这段逻辑刻意不 import electron，所以能在这里用普通 node 直接把"打包版会拿到什么"钉死。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { ensureParentDir, resolveDbFile, resolveSchemaFile, resolveSeedDir } from '../data-paths'

const APP_PATH = join(process.cwd()) // 跑测试时 cwd = apps/desktop
const USER_DATA = join(tmpdir(), 'myave-userdata-test')

test('打包版：库落在 <userData>/myave.db（不是仓库里的 db/）', () => {
  const file = resolveDbFile({
    isPackaged: true,
    userDataPath: USER_DATA,
    appPath: APP_PATH,
    env: {}
  })
  assert.equal(file, join(USER_DATA, 'myave.db'))
  assert.equal(file.includes(join('db', 'myave.db')) && file.startsWith(APP_PATH), false, '打包版不该写到仓库目录')
})

test('MYAVE_DB 环境变量优先级最高（开发/打包都让路）', () => {
  const override = join(tmpdir(), 'myave-override', 'custom.db')
  assert.equal(
    resolveDbFile({ isPackaged: true, userDataPath: USER_DATA, appPath: APP_PATH, env: { MYAVE_DB: override } }),
    override
  )
  assert.equal(
    resolveDbFile({ isPackaged: false, userDataPath: USER_DATA, appPath: APP_PATH, env: { MYAVE_DB: override } }),
    override
  )
  assert.equal(
    resolveDbFile({ isPackaged: false, userDataPath: USER_DATA, appPath: APP_PATH, env: { MYAVE_DB: '   ' } }).includes(
      'myave.db'
    ),
    true,
    '空白覆盖值应被忽略'
  )
})

test('开发版：库落在仓库根 db/myave.db（Electron 与 Python 打开同一个库）', () => {
  const file = resolveDbFile({ isPackaged: false, userDataPath: USER_DATA, appPath: APP_PATH, env: {} })
  assert.equal(file, resolve(process.cwd(), '..', '..', 'db', 'myave.db'))
  assert.equal(existsSync(join(file, '..')), true, '开发期的 db/ 目录应当已经存在')
})

test('打包版：schema.sql 从 <resourcesPath>/db/schema.sql 取（extraResources 的落点）', () => {
  const resources = mkdtempSync(join(tmpdir(), 'myave-resources-'))
  try {
    mkdirSync(join(resources, 'db'), { recursive: true })
    writeFileSync(join(resources, 'db', 'schema.sql'), '-- packaged schema\n')
    const file = resolveSchemaFile({
      isPackaged: true,
      resourcesPath: resources,
      appPath: APP_PATH
    })
    assert.equal(file, join(resources, 'db', 'schema.sql'))
  } finally {
    rmSync(resources, { recursive: true, force: true })
  }
})

test('打包版缺 schema.sql 时会回落到仓库（开发机可跑、真装机必须报清楚错）', () => {
  const resources = mkdtempSync(join(tmpdir(), 'myave-resources-empty-'))
  try {
    const file = resolveSchemaFile({ isPackaged: true, resourcesPath: resources, appPath: APP_PATH })
    // 开发机上仓库就在原地，所以这里应当回落到真 schema.sql；真装机没有仓库，数据层会抛明确错误
    assert.equal(existsSync(file), true, '回落路径应当指向一个真实存在的 schema.sql')
    assert.match(file, /schema\.sql$/)
  } finally {
    rmSync(resources, { recursive: true, force: true })
  }
})

test('开发版：schema.sql 直接取仓库根那一份（唯一真相源，不抄第二份 DDL）', () => {
  const file = resolveSchemaFile({ isPackaged: false, resourcesPath: '', appPath: APP_PATH })
  assert.equal(file, resolve(process.cwd(), '..', '..', 'db', 'schema.sql'))
})

test('ensureParentDir：userData 第一次用时不存在的目录也能建出来', () => {
  const base = mkdtempSync(join(tmpdir(), 'myave-mkdir-'))
  try {
    const nested = join(base, 'a', 'b', 'c', 'myave.db')
    assert.equal(existsSync(join(base, 'a')), false)
    ensureParentDir(nested)
    assert.equal(existsSync(join(base, 'a', 'b', 'c')), true)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('打包版：播种目录从 <resourcesPath>/db/seed 取（extraResources 的落点）', () => {
  const resources = mkdtempSync(join(tmpdir(), 'myave-seed-'))
  try {
    mkdirSync(join(resources, 'db', 'seed'), { recursive: true })
    const dir = resolveSeedDir({ isPackaged: true, resourcesPath: resources, appPath: APP_PATH })
    assert.equal(dir, join(resources, 'db', 'seed'))
  } finally {
    rmSync(resources, { recursive: true, force: true })
  }
})

test('开发版：播种目录取仓库根 db/seed，且两份 JSON 都在', () => {
  const dir = resolveSeedDir({ isPackaged: false, resourcesPath: '', appPath: APP_PATH })
  assert.equal(dir, resolve(process.cwd(), '..', '..', 'db', 'seed'))
  assert.equal(existsSync(join(dir, 'characters.json')), true, 'characters.json 不在，播种会失败')
  assert.equal(existsSync(join(dir, 'episodes.json')), true, 'episodes.json 不在，播种会失败')
})
