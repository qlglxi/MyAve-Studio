/**
 * 自定义配色方案自检（P2-T09）
 *
 * 被测的两块都不 import electron：
 *   · `shared/custom-theme.ts` —— 校验与解析（颜色白名单 / 名字 / 坏数据容错 / CSS 变量映射）；
 *   · `main/data/custom-theme.ts` —— settings 读写（用假库喂它那几条 SQL）。
 * 真机那条路（存完真的写进 `<html>` 的 style、内置主题不可删）走 scripts/custom-theme-probe.cjs。
 *
 * 重点钉四件事：
 *   1. **颜色白名单**：只放行纯色字面量 —— 这关系到"渲染层能不能靠它注入样式"；
 *   2. 内置两套删不到（列表里只有自定义方案，删除接口只认 t-xxxxxxxx）；
 *   3. 库里的坏数据不会让主题页打不开（逐条丢弃 + 一句 notice）；
 *   4. 覆盖/删除/停用之后，当前生效值不会指向一个不存在的方案。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Database } from 'better-sqlite3'
import {
  CUSTOM_THEME_TOKENS,
  MAX_CUSTOM_THEME_NAME,
  makeCustomThemeId,
  parseCustomThemes,
  sanitizeColor,
  sanitizeName,
  sanitizeTokens,
  toCssVariables
} from '../../../shared/custom-theme'
import {
  CUSTOM_THEME_ACTIVE_KEY,
  CUSTOM_THEME_LIST_KEY,
  NO_CUSTOM_THEME,
  deleteCustomTheme,
  readCustomThemes,
  saveCustomTheme,
  setActiveCustomTheme
} from '../custom-theme'

// ---------------------------------------------------------------------------
// 假库（settings 表那三条 SQL：SELECT / INSERT..ON CONFLICT / DELETE）
// ---------------------------------------------------------------------------

function fakeDb(initial: Record<string, string> = {}): { db: Database; rows: Map<string, string> } {
  const rows = new Map<string, string>(Object.entries(initial))
  const fake = {
    prepare(sql: string) {
      if (/select\s+value\s+from\s+settings/i.test(sql)) {
        return { get: (key: string) => (rows.has(key) ? { value: rows.get(key) as string } : undefined) }
      }
      if (/insert\s+into\s+settings/i.test(sql)) {
        return {
          run: (key: string, value: string) => {
            rows.set(key, value)
            return { changes: 1 }
          }
        }
      }
      if (/delete\s+from\s+settings/i.test(sql)) {
        return {
          run: (key: string) => {
            rows.delete(key)
            return { changes: 1 }
          }
        }
      }
      throw new Error('自检用的假库不认识这条 SQL：' + sql)
    }
  }
  return { db: fake as unknown as Database, rows }
}

const goodTokens = { '--myave-primary': '#5a6fe0', '--myave-accent': '#ff8ab6' }

// ---------------------------------------------------------------------------
// 校验与解析（纯逻辑）
// ---------------------------------------------------------------------------

test('颜色白名单：只放行纯色字面量，样式注入类的值一律拒绝', () => {
  for (const ok of ['#fff', '#ffff', '#5a6fe0', '#5A6FE0FF', 'rgb(1,2,3)', 'rgba(1, 2, 3, 0.5)', 'hsl(200 50% 50%)', 'hsl(200, 50%, 50%)']) {
    assert.notEqual(sanitizeColor(ok), null, `应当接受：${ok}`)
  }
  for (const bad of [
    '',
    'red',
    'var(--myave-primary)',
    'url(https://evil/x.png)',
    'expression(alert(1))',
    '#12345',
    'rgb(1,2,3); background: url(x)',
    'linear-gradient(#fff, #000)',
    '\\75 rl(x)',
    '#'.padEnd(70, 'a'),
    null,
    42,
    {}
  ]) {
    assert.equal(sanitizeColor(bad), null, `必须拒绝：${JSON.stringify(bad)}`)
  }
})

test('令牌表校验：坏键坏值逐个丢，一个有效项都没有就返回 null', () => {
  assert.deepEqual(sanitizeTokens({ '--myave-primary': '#fff', '--myave-font-body': 'Comic Sans' }), { '--myave-primary': '#fff' })
  assert.deepEqual(sanitizeTokens({ '--myave-primary': 'javascript:alert(1)' }), null)
  assert.deepEqual(sanitizeTokens({ '--not-a-token': '#fff' }), null)
  assert.equal(sanitizeTokens(null), null)
  assert.equal(sanitizeTokens([]), null)
  // 17 个颜色令牌都在白名单里（加新颜色令牌时这条会提醒同步）
  assert.equal(CUSTOM_THEME_TOKENS.length, 17)
})

test('方案名：去空白、去控制字符、限长；空名拒绝', () => {
  assert.equal(sanitizeName('  黄昏 Live  '), '黄昏 Live')
  assert.equal(sanitizeName('a'.repeat(50))?.length, MAX_CUSTOM_THEME_NAME)
  assert.equal(sanitizeName('a\u0000b\u001fc'), 'abc')
  assert.equal(sanitizeName('   '), null)
  assert.equal(sanitizeName(''), null)
  assert.equal(sanitizeName(123), null)
})

test('id 生成：形状固定、不重复（撞了就换一个）', () => {
  const fixed = makeCustomThemeId([], () => 0x12345678 / 0xffffffff)
  assert.match(fixed, /^t-[0-9a-f]{8}$/)
  // 前两次都撞、第三次才空出来
  let calls = 0
  const seq = [0.5, 0.5, 0.25]
  const id = makeCustomThemeId(['t-80000000'], () => seq[Math.min(calls++, 2)] as number)
  assert.notEqual(id, 't-80000000')
})

test('库里的坏数据：整段不是 JSON / 不是数组 / 单条坏 / id 重复 —— 都不许炸，逐条丢', () => {
  assert.deepEqual(parseCustomThemes('这不是 JSON'), { list: [], dropped: 1 })
  assert.deepEqual(parseCustomThemes('{"a":1}'), { list: [], dropped: 1 })
  assert.deepEqual(parseCustomThemes(null), { list: [], dropped: 0 })

  const mixed = JSON.stringify([
    { id: 't-11111111', name: '好的', tokens: goodTokens, updatedAt: '2026-10-13T10:00:00.000Z' },
    { id: 'mygo', name: '内置不能进来', tokens: goodTokens },
    { id: 't-22222222', name: '', tokens: goodTokens },
    { id: 't-33333333', name: '颜色全坏', tokens: { '--myave-primary': 'red' } },
    { id: 't-11111111', name: '重复 id', tokens: goodTokens },
    'not an object'
  ])
  const parsed = parseCustomThemes(mixed)
  assert.equal(parsed.list.length, 1, '只有第一条是好的')
  assert.equal(parsed.list[0]?.name, '好的')
  assert.equal(parsed.dropped, 5)
})

test('列表按最后保存时间倒序（最新的在前）', () => {
  const raw = JSON.stringify([
    { id: 't-11111111', name: '旧的', tokens: goodTokens, updatedAt: '2026-10-01T00:00:00.000Z' },
    { id: 't-22222222', name: '新的', tokens: goodTokens, updatedAt: '2026-10-13T00:00:00.000Z' }
  ])
  assert.deepEqual(
    parseCustomThemes(raw).list.map((item) => item.name),
    ['新的', '旧的']
  )
})

test('CSS 变量映射：只出方案里有的那几个令牌', () => {
  const vars = toCssVariables({ id: 't-11111111', name: 'x', tokens: { '--myave-bg': '#101010' }, updatedAt: '' })
  assert.deepEqual(vars, { '--myave-bg': '#101010' })
})

// ---------------------------------------------------------------------------
// settings 读写（假库）
// ---------------------------------------------------------------------------

test('初始状态：没有方案、没在用自定义、不唠叨', () => {
  const { db } = fakeDb()
  assert.deepEqual(readCustomThemes(db), { list: [], activeId: null, notice: null })
})

test('存一套：拿到 id、进列表、自动生效；库里的键就是我们约定的那两个', () => {
  const { db, rows } = fakeDb()
  const state = saveCustomTheme(db, { name: '黄昏 Live', tokens: goodTokens })
  assert.equal(state.list.length, 1)
  const saved = state.list[0]!
  assert.match(saved.id, /^t-[0-9a-f]{8}$/)
  assert.equal(saved.name, '黄昏 Live')
  assert.equal(state.activeId, saved.id, '存完就选中它')
  assert.equal(rows.get(CUSTOM_THEME_ACTIVE_KEY), saved.id)
  assert.match(String(rows.get(CUSTOM_THEME_LIST_KEY)), /黄昏 Live/)
})

test('覆盖：按 id 写回，id 不变、列表不多一条；覆盖不存在的 id 要报错', () => {
  const { db } = fakeDb()
  const first = saveCustomTheme(db, { name: '第一版', tokens: goodTokens })
  const id = first.list[0]!.id
  const second = saveCustomTheme(db, { id, name: '改了名', tokens: { '--myave-bg': '#101010' } })
  assert.equal(second.list.length, 1)
  assert.equal(second.list[0]!.id, id)
  assert.equal(second.list[0]!.name, '改了名')
  assert.deepEqual(second.list[0]!.tokens, { '--myave-bg': '#101010' })
  assert.throws(() => saveCustomTheme(db, { id: 't-99999999', name: 'x', tokens: goodTokens }), /不在了/)
})

test('名字空 / 颜色全不合法 都会被拒（不写库）', () => {
  const { db, rows } = fakeDb()
  assert.throws(() => saveCustomTheme(db, { name: '   ', tokens: goodTokens }), /方案名不能为空/)
  assert.throws(() => saveCustomTheme(db, { name: 'x', tokens: { '--myave-primary': 'red' } }), /一个有效颜色都没有/)
  assert.equal(rows.size, 0, '被拒之后一个键都不该写')
})

test('最多存 24 套：到顶之后再存要报错（不是静默丢掉）', () => {
  const { db } = fakeDb()
  for (let i = 0; i < 24; i += 1) saveCustomTheme(db, { name: `方案 ${i}`, tokens: { '--myave-bg': '#101010' } })
  assert.equal(readCustomThemes(db).list.length, 24)
  assert.throws(() => saveCustomTheme(db, { name: '第 25 套', tokens: goodTokens }), /最多存 24 套/)
})

test('删除：内置主题删不到；删掉正在用的那套会自动回到内置主题', () => {
  const { db } = fakeDb()
  const state = saveCustomTheme(db, { name: '要删的', tokens: goodTokens })
  const id = state.list[0]!.id
  assert.equal(state.activeId, id)

  // 内置主题不在这个列表里 —— 拿 'mygo' 当 id 一律拒
  assert.throws(() => deleteCustomTheme(db, 'mygo'), /只认自定义方案的 id/)
  assert.throws(() => deleteCustomTheme(db, 't-99999999'), /已经不在了/)

  const after = deleteCustomTheme(db, id)
  assert.deepEqual(after.list, [])
  assert.equal(after.activeId, null, '删的是正在用的那套 → 选择跟着落地')
  assert.equal(readCustomThemes(db).activeId, null)
})

test('选用 / 停用：none 就是回到内置主题；不存在的 id 要报错', () => {
  const { db } = fakeDb()
  const state = saveCustomTheme(db, { name: 'A', tokens: goodTokens })
  const id = state.list[0]!.id
  assert.equal(setActiveCustomTheme(db, NO_CUSTOM_THEME).activeId, null)
  assert.equal(setActiveCustomTheme(db, id).activeId, id)
  assert.throws(() => setActiveCustomTheme(db, 't-99999999'), /不在了/)
  assert.throws(() => setActiveCustomTheme(db, 'mygo'), /id 不认识/)
})

test('库里的 active 指向一个不存在的方案时：如实提示，并按"没在用"处理', () => {
  const { db } = fakeDb({
    [CUSTOM_THEME_LIST_KEY]: JSON.stringify([{ id: 't-11111111', name: 'A', tokens: goodTokens, updatedAt: new Date().toISOString() }]),
    [CUSTOM_THEME_ACTIVE_KEY]: 't-99999999'
  })
  const state = readCustomThemes(db)
  assert.equal(state.activeId, null)
  assert.match(String(state.notice), /找不到了/)
})

test('列表里有坏条目时：好的留下、坏的丢掉，并给一句提示', () => {
  const { db } = fakeDb({
    [CUSTOM_THEME_LIST_KEY]: JSON.stringify([
      { id: 't-11111111', name: '好的', tokens: goodTokens, updatedAt: new Date().toISOString() },
      { id: 't-22222222', name: '坏的', tokens: { '--myave-primary': 'red' } }
    ])
  })
  const state = readCustomThemes(db)
  assert.equal(state.list.length, 1)
  assert.match(String(state.notice), /1 条自定义主题读不出来/)
})

test('删光之后 list 那个键也删掉（库里不留空数组）', () => {
  const { db, rows } = fakeDb()
  const state = saveCustomTheme(db, { name: 'A', tokens: goodTokens })
  deleteCustomTheme(db, state.list[0]!.id)
  assert.equal(rows.has(CUSTOM_THEME_LIST_KEY), false)
})
