/**
 * 三合一联动自检（P2-T08）
 *
 * 被测的两块都不 import electron：
 *   · `main/theme/linkage.ts` —— 联动逻辑本身（依赖全部注入）；
 *   · `main/data/theme.ts` 的联动开关读写 —— 用假库喂它那两条 SQL。
 * 所以在普通 node 里跑得动（真机那条路走 scripts/linkage-probe.cjs）。
 *
 * 这里钉住四条最容易写错的规矩：
 *   1. 默认联动：切主题时两项都跟着换；
 *   2. 解耦项不被覆盖：主人固定住的那一项，切主题时**一动不动**；
 *   3. **联动自己不写标记**：否则第一次切主题就把自己解耦了，联动从此永远失效（最难发现的一种）；
 *   4. 主题那套没素材时，宁可"不变"也不套一个取不到的位（现在内置背景图位就是空的）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Database } from 'better-sqlite3'
import { readThemeLink, readThemeLinkage, writeThemeLink } from '../../data/theme'
import { applyThemeDefaultsOnStartup, setItemLink, syncMediaToTheme, unpinOnManualPick, type LinkageDeps } from '../linkage'
import type { LinkableItem } from '../../data/theme'

/** 一个小记账器：记录每项被套用过几次、标记被写过几次、以及"哪些位现在有素材"。 */
function deps(
  options: {
    linked?: Partial<Record<LinkableItem, boolean>>
    available?: Partial<Record<LinkableItem, boolean>>
    throwOnApply?: boolean
    /** 主人以前有没有选过（库里有没有那一行）：默认"没选过" */
    stored?: Partial<Record<LinkableItem, boolean>>
  } = {}
) {
  const applied: Array<{ item: LinkableItem; theme: string }> = []
  const writes: Array<{ item: LinkableItem; linked: boolean }> = []
  const linked: Record<LinkableItem, boolean> = { background: true, audio: true, ...options.linked }
  const available: Record<LinkableItem, boolean> = { background: true, audio: true, ...options.available }
  const stored: Record<LinkableItem, boolean> = { background: false, audio: false, ...options.stored }
  const api: LinkageDeps = {
    readLink: (item) => linked[item],
    writeLink: (item, value) => {
      writes.push({ item, linked: value })
      linked[item] = value
    },
    isAvailable: (item) => available[item],
    hasStored: (item) => stored[item],
    apply: (item, theme) => {
      if (options.throwOnApply) throw new Error('文件刚好被删了')
      applied.push({ item, theme })
    }
  }
  return { api, applied, writes, linked, available, stored }
}

test('默认联动：切主题时背景图与音乐都跟着换成这一套的位', () => {
  const d = deps()
  const outcome = syncMediaToTheme('mujica', d.api)
  assert.equal(outcome.background, 'applied')
  assert.equal(outcome.audio, 'applied')
  assert.deepEqual(d.applied, [
    { item: 'background', theme: 'mujica' },
    { item: 'audio', theme: 'mujica' }
  ])
})

test('联动自己**不写任何标记**（写了就会自我解耦，联动从此永远失效）', () => {
  const d = deps()
  syncMediaToTheme('mujica', d.api)
  assert.deepEqual(d.writes, [], 'syncMediaToTheme 不许碰联动标记')
})

test('解耦项不被覆盖：固定住的那一项一动不动，另一项照常跟着换', () => {
  const d = deps({ linked: { background: false } })
  const outcome = syncMediaToTheme('mujica', d.api)
  assert.equal(outcome.background, 'pinned')
  assert.equal(outcome.audio, 'applied')
  assert.deepEqual(d.applied, [{ item: 'audio', theme: 'mujica' }], '固定住的背景图不能被碰')
})

test('主题这一套没素材时：不套用、如实回报 unavailable（宁可不变，也不给一张取不到的图）', () => {
  const d = deps({ available: { background: false } })
  const outcome = syncMediaToTheme('mujica', d.api)
  assert.equal(outcome.background, 'unavailable')
  assert.equal(outcome.audio, 'applied')
  assert.deepEqual(d.applied, [{ item: 'audio', theme: 'mujica' }])
})

test('套用过程中抛错不会让主题切换失败：收成 unavailable 就好', () => {
  const d = deps({ throwOnApply: true })
  const outcome = syncMediaToTheme('mujica', d.api)
  assert.equal(outcome.background, 'unavailable')
  assert.equal(outcome.audio, 'unavailable')
})

test('固定住：写标记、不套用；恢复联动：**立刻**套用当前主题那一套（不让主人等下次切主题）', () => {
  const d = deps()
  assert.equal(setItemLink('background', false, d.api, 'mujica'), 'pinned')
  assert.deepEqual(d.writes, [{ item: 'background', linked: false }])
  assert.deepEqual(d.applied, [], '固定住不该套用任何东西')

  assert.equal(setItemLink('background', true, d.api, 'mujica'), 'applied')
  assert.deepEqual(d.writes, [
    { item: 'background', linked: false },
    { item: 'background', linked: true }
  ])
  assert.deepEqual(d.applied, [{ item: 'background', theme: 'mujica' }], '恢复联动要立刻生效')
})

test('恢复联动但那一套没素材：标记照样恢复，结果回报 unavailable', () => {
  const d = deps({ available: { audio: false } })
  assert.equal(setItemLink('audio', true, d.api, 'mygo'), 'unavailable')
  assert.equal(d.linked.audio, true, '标记要恢复成"跟随"')
  assert.deepEqual(d.applied, [], '没素材就不套用')
})

test('手动挑选即解耦（由 IPC 那条"人点"的路调用）', () => {
  const d = deps()
  unpinOnManualPick('audio', d.api)
  assert.deepEqual(d.writes, [{ item: 'audio', linked: false }])
})

test('启动时填主题默认媒体：只在"从来没选过 + 跟随主题 + 有素材"三条都满足时动手', () => {
  // 什么都没选过 → 两项都填上主题自带的
  const fresh = deps()
  const first = applyThemeDefaultsOnStartup('mygo', fresh.api)
  assert.deepEqual(first, { theme: 'mygo', background: 'applied', audio: 'applied', })
  assert.deepEqual(fresh.applied, [
    { item: 'background', theme: 'mygo' },
    { item: 'audio', theme: 'mygo' }
  ])

  // 主人以前明确选过"不用背景图"（库里有那一行）→ 启动时不许替他做主
  const chosen = deps({ stored: { background: true } })
  const second = applyThemeDefaultsOnStartup('mygo', chosen.api)
  assert.equal(second.background, 'pinned', '选过就是选过，包括"不用"')
  assert.equal(second.audio, 'applied')
  assert.deepEqual(chosen.applied, [{ item: 'audio', theme: 'mygo' }])

  // 固定住的那一项不动
  const pinned = deps({ linked: { audio: false } })
  assert.deepEqual(applyThemeDefaultsOnStartup('mujica', pinned.api), {
    theme: 'mujica',
    background: 'applied',
    audio: 'pinned'
  })

  // 主题那套没素材 → 不填（现在内置背景图位就是空的）
  const empty = deps({ available: { background: false } })
  assert.equal(applyThemeDefaultsOnStartup('mygo', empty.api).background, 'unavailable')
})

// ---------------------------------------------------------------------------
// 联动开关的库读写（假库）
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
      throw new Error('自检用的假库不认识这条 SQL：' + sql)
    }
  }
  return { db: fake as unknown as Database, rows }
}

test('库里的联动开关：没存过=跟随（PRD 默认联动）、写 0/1、脏值按跟随处理', () => {
  const { db, rows } = fakeDb()
  assert.equal(readThemeLink(db, 'background'), true, '默认联动')
  assert.equal(readThemeLink(db, 'audio'), true)

  assert.equal(writeThemeLink(db, 'background', false), 'background')
  assert.equal(rows.get('link.background'), '0')
  assert.equal(readThemeLink(db, 'background'), false)
  assert.equal(readThemeLink(db, 'audio'), true, '只动了背景图那一项')

  writeThemeLink(db, 'audio', true)
  assert.deepEqual(readThemeLinkage(db), { background: false, audio: true })

  // 脏值：既不是 '1' 也不是 '0' → 按默认（跟随）处理，并把真相留给运行时回报
  rows.set('link.background', 'maybe')
  assert.equal(readThemeLink(db, 'background'), true)

  assert.throws(() => writeThemeLink(db, 'theme', true), /只认 background \/ audio/)
  assert.throws(() => writeThemeLink(db, 'audio', 'yes'), /只能是 true \/ false/)
})
