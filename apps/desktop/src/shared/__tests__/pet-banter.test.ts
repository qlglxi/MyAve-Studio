import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BANTER_MAX_PER_HOUR_MAX,
  createBanterLimiter,
  parseBanters,
  pickBanter,
  sceneForNow
} from '../pet-banter'

/**
 * 两只互相吐槽（DP-09）的纯逻辑。
 *
 * 钉住三件：坏条目逐条丢弃、不拿别的场景凑数、一小时内绝不超发。
 */

const good = {
  banters: [
    { id: 'a', scene: 'idle', from: 'anon', to: 'sakiko', fromLine: '喂', toLine: '嗯' },
    { id: 'b', scene: 'hourly', from: 'sakiko', to: 'anon', fromLine: '整点', toLine: '哦' }
  ]
}

test('解析：好的都留下，坏的逐条丢掉（不让一条坏数据废掉整池）', () => {
  const parsed = parseBanters({
    banters: [
      ...good.banters,
      { id: 'a', scene: 'idle', from: 'anon', to: 'sakiko', fromLine: '重复 id', toLine: '要丢' },
      { id: 'c', scene: 'nonsense', from: 'anon', to: 'sakiko', fromLine: 'x', toLine: 'y' },
      { id: 'd', scene: 'idle', from: 'anon', to: 'anon', fromLine: '自己跟自己说', toLine: '要丢' },
      { id: 'e', scene: 'idle', from: 'anon', to: 'sakiko', fromLine: '', toLine: 'y' },
      { id: 'f', scene: 'idle', from: 'anon', to: 'sakiko', fromLine: '长'.repeat(200), toLine: 'y' },
      null,
      'hello'
    ]
  })
  assert.deepEqual(parsed.map((item) => item.id), ['a', 'b'])
})

test('解析：整份不是对象 / 没有 banters 数组 → 空数组（不抛）', () => {
  assert.deepEqual(parseBanters(null), [])
  assert.deepEqual(parseBanters({}), [])
  assert.deepEqual(parseBanters('nope'), [])
})

test('按场景挑：没有这个场景就 null，绝不拿别的场景凑数', () => {
  const pool = parseBanters(good)
  assert.equal(pickBanter(pool, 'idle', () => 0)?.id, 'a')
  assert.equal(pickBanter(pool, 'late-night', () => 0), null)
  assert.equal(pickBanter([], 'idle'), null)
})

test('时间 → 场景：23 点后与清晨算深夜，整点算 hourly，其它不触发', () => {
  const at = (hour: number, minute: number): Date => {
    const date = new Date(2026, 9, 21, hour, minute, 0)
    return date
  }
  assert.equal(sceneForNow(at(23, 30)), 'late-night')
  assert.equal(sceneForNow(at(2, 15)), 'late-night')
  assert.equal(sceneForNow(at(14, 0)), 'hourly')
  assert.equal(sceneForNow(at(14, 5)), null, '不是整点就不硬凑触发')
})

test('限流：一小时内最多 N 次；0 = 永远不说', () => {
  const limiter = createBanterLimiter(2)
  const now = Date.UTC(2026, 9, 21, 10, 0, 0)
  assert.equal(limiter.tryTake(now), true)
  assert.equal(limiter.tryTake(now + 1000), true)
  assert.equal(limiter.tryTake(now + 2000), false, '第三次要挡住')
  // 过了一小时窗口，老的记录被清掉
  assert.equal(limiter.tryTake(now + 60 * 60 * 1000 + 1), true)

  const silent = createBanterLimiter(0)
  assert.equal(silent.tryTake(now), false)
  assert.equal(silent.count(now), 0)

  assert.equal(BANTER_MAX_PER_HOUR_MAX, 6, '上限别太高，再多就烦人了')
})
