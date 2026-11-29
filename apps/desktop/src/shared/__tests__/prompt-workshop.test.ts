import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  COMPOSE_DEFAULTS,
  PROMPT_AXES,
  RECIPE_SCHEMA,
  compose,
  describeWarning,
  exportRecipe,
  importRecipe,
  searchTerms,
  validateLibrary
} from '../prompt-workshop'
import type { PromptLibrary, PromptRecipe, SelectionItem } from '../prompt-workshop'
import { PROMPT_LIBRARY, axisCounts } from '../prompt-library'

/**
 * 提示词工坊的自检（P5-T04）。
 *
 * 重点不是"跑得通"，是三条不许退让的性质：
 *   · compose() 是纯函数 —— 同一输入永远同一输出，配方卡才敢往返；
 *   · 程序不替用户做删改 —— 互斥只提醒、超长从尾部撤；
 *   · 词库坏了当场炸 —— 不许半死不活地跑。
 */

/** 一份最小词库：测算法用，不牵扯真实词库的内容 */
const MINI: PromptLibrary = validateLibrary({
  version: 'test',
  terms: [
    { id: 'subject.girl', axis: 'subject', zh: '少女', en: '1girl', excludes: ['subject.boy'] },
    { id: 'subject.boy', axis: 'subject', zh: '少年', en: '1boy', excludes: ['subject.girl'] },
    { id: 'action.smile', axis: 'action', zh: '微笑', en: 'smile' },
    { id: 'scene.room', axis: 'scene', zh: '房间', en: 'room' },
    { id: 'lighting.neon', axis: 'lighting', zh: '霓虹', en: 'neon lights', weight: 1.2 },
    { id: 'camera.close', axis: 'camera', zh: '特写', en: 'close-up' },
    { id: 'style.anime', axis: 'style', zh: '动漫', en: 'anime' },
    { id: 'style.dup', axis: 'style', zh: '重复项', en: 'anime' },
    // 专门用来测截断的长串（41 字）
    { id: 'style.long', axis: 'style', zh: '长串画质', en: 'masterpiece, best quality, ultra detailed, 8k' }
  ]
})

function pick(...ids: string[]): SelectionItem[] {
  return ids.map((id) => {
    const term = MINI.terms.find((row) => row.id === id)
    if (!term) throw new Error(`测试写错了：没有 ${id}`)
    return { termId: id, axis: term.axis }
  })
}

/* ── 词库 ─────────────────────────────────────────────────── */

test('真实词库 ≥ 300 条，六轴各自过规格书下限', () => {
  assert.ok(PROMPT_LIBRARY.terms.length >= 300, `词库只有 ${PROMPT_LIBRARY.terms.length} 条`)
  const counts = axisCounts(PROMPT_LIBRARY, 'positive')
  const floors: Record<string, number> = { subject: 40, action: 40, scene: 50, lighting: 40, camera: 40, style: 50 }
  for (const axis of PROMPT_AXES) {
    assert.ok((counts[axis] ?? 0) >= floors[axis], `${axis} 只有 ${counts[axis] ?? 0} 条，低于 ${floors[axis]}`)
  }
})

test('词条 id 的格式与轴一致（防止 subject.x 挂到 action 上）', () => {
  for (const term of PROMPT_LIBRARY.terms) {
    assert.ok(term.id.startsWith(`${term.axis}.`), `${term.id} 的前缀和 axis=${term.axis} 对不上`)
  }
})

test('excludes 指向的词条都真实存在', () => {
  const ids = new Set(PROMPT_LIBRARY.terms.map((term) => term.id))
  for (const term of PROMPT_LIBRARY.terms) {
    for (const other of term.excludes ?? []) {
      assert.ok(ids.has(other), `${term.id} 的 excludes 里有个不存在的 id：${other}`)
    }
  }
})

test('坏词库必须抛错，不许静默跳过', () => {
  assert.throws(() => validateLibrary({ version: 'x', terms: [{ id: 'a.b', axis: 'nope', zh: 'x', en: 'x' }] }), /axis/)
  assert.throws(
    () => validateLibrary({ version: 'x', terms: [{ id: 'a.b', axis: 'subject', zh: '', en: 'x' }] }),
    /中文名/
  )
  assert.throws(
    () =>
      validateLibrary({
        version: 'x',
        terms: [
          { id: 'a.b', axis: 'subject', zh: '甲', en: 'x' },
          { id: 'a.b', axis: 'subject', zh: '乙', en: 'y' }
        ]
      }),
    /重复/
  )
  assert.throws(() => validateLibrary(null), /不是对象/)
})

/* ── 搜索 ─────────────────────────────────────────────────── */

test('搜索三个字段都命中：中文名 / 英文 / 别名', () => {
  const terms = PROMPT_LIBRARY.terms
  assert.ok(searchTerms(terms, '逆光').length >= 1, '中文名应该命中')
  assert.ok(searchTerms(terms, 'backlight').length >= 1, '英文应该命中')
  assert.ok(searchTerms(terms, '背光').length >= 1, '别名应该命中')
  assert.equal(searchTerms(terms, '').length, terms.length, '空查询返回全部')
  assert.equal(searchTerms(terms, 'zzzz-不存在的词').length, 0)
})

test('中文搜索命中自己（任取 50 条用它的 zh 搜都能搜到）', () => {
  for (const term of PROMPT_LIBRARY.terms.slice(0, 50)) {
    const hits = searchTerms(PROMPT_LIBRARY.terms, term.zh)
    assert.ok(
      hits.some((row) => row.id === term.id),
      `用「${term.zh}」搜不到 ${term.id}`
    )
  }
})

/* ── compose 的性质 ───────────────────────────────────────── */

test('轴间按固定顺序拼接，与 selection 的传入顺序无关', () => {
  const shuffled = pick('style.anime', 'subject.girl', 'camera.close', 'action.smile')
  const output = compose({ selection: shuffled }, MINI)
  assert.equal(output.positive, '1girl, smile, close-up, anime')

  const ordered = pick('subject.girl', 'action.smile', 'camera.close', 'style.anime')
  assert.equal(compose({ selection: ordered }, MINI).positive, output.positive, '顺序不该影响力结果')
})

test('纯函数：同样输入调两次，输出逐字段相同', () => {
  const input = { selection: pick('subject.girl', 'lighting.neon'), freeText: '校服' }
  assert.deepEqual(compose(input, MINI), compose(input, MINI))
})

test('权重 ≠ 1 才加括号；= 1 不加', () => {
  // lighting.neon 自带 1.2
  assert.equal(compose({ selection: pick('lighting.neon') }, MINI).positive, '(neon lights:1.2)')
  // 显式给 1 就不该出现括号
  const flat = compose({ selection: [{ termId: 'lighting.neon', axis: 'lighting', weight: 1 }] }, MINI)
  assert.equal(flat.positive, 'neon lights')
  // weightSyntax=none 时一律不加
  const plain = compose({ selection: pick('lighting.neon'), opts: { weightSyntax: 'none' } }, MINI)
  assert.equal(plain.positive, 'neon lights')
})

test('同一英文串去重，并报 DUPLICATE', () => {
  const output = compose({ selection: pick('style.anime', 'style.dup') }, MINI)
  assert.equal(output.positive, 'anime')
  assert.equal(output.warnings.filter((row) => row.code === 'DUPLICATE').length, 1)
})

test('dedupe=false 时两条都留着，且不报 DUPLICATE', () => {
  const output = compose({ selection: pick('style.anime', 'style.dup'), opts: { dedupe: false } }, MINI)
  assert.equal(output.positive, 'anime, anime')
  assert.equal(output.warnings.filter((row) => row.code === 'DUPLICATE').length, 0)
})

test('互斥词：两条都保留在输出里，只报 EXCLUDED（不替用户删）', () => {
  const output = compose({ selection: pick('subject.girl', 'subject.boy') }, MINI)
  assert.ok(output.positive.includes('1girl') && output.positive.includes('1boy'), '两条都得留着')
  const excluded = output.warnings.filter((row) => row.code === 'EXCLUDED')
  assert.equal(excluded.length, 1, '双向互斥只报一条')
})

test('freeText 原样拼在最前面，不翻译不改写不修剪内部空格', () => {
  const output = compose({ selection: pick('subject.girl'), freeText: '  校服，  微微侧头 ' }, MINI)
  assert.ok(output.positive.startsWith('  校服，  微微侧头 '), `实际是：${output.positive}`)
  assert.ok(output.positive.endsWith('1girl'))
})

test('超长时从最后一个轴开始撤，置 truncated 并报 OVERLENGTH', () => {
  // 五项拼起来 71 字，上限压到 60：只会撤掉最后一个轴（风格）的那条
  const output = compose(
    {
      selection: pick('subject.girl', 'action.smile', 'scene.room', 'camera.close', 'style.long'),
      opts: { maxChars: 60 }
    },
    MINI
  )
  assert.equal(output.truncated, true)
  assert.ok(output.positive.length <= 60, `截断后还有 ${output.positive.length} 字`)
  // 主体应该还在（撤是从尾部开始的）
  assert.ok(output.positive.includes('1girl'), '主体不该被撤掉')
  assert.ok(output.positive.includes('smile'), '动作也不该先被撤')
  assert.ok(!output.positive.includes('masterpiece'), '风格轴应该先被撤')
  assert.equal(output.warnings.filter((row) => row.code === 'OVERLENGTH').length, 1)
})

test('resolved 回填中文与英文的对应（被撤掉的不再回填）', () => {
  const output = compose({ selection: pick('subject.girl', 'lighting.neon') }, MINI)
  const girl = output.resolved.find((row) => row.termId === 'subject.girl')
  assert.equal(girl?.zh, '少女')
  assert.equal(girl?.en, '1girl')

  const truncated = compose(
    {
      selection: pick('subject.girl', 'action.smile', 'scene.room', 'camera.close', 'style.long'),
      opts: { maxChars: 60 }
    },
    MINI
  )
  assert.ok(!truncated.resolved.some((row) => row.termId === 'style.long'), '被撤掉的词不该还在 resolved 里')
})

test('词库里没有的 id → UNKNOWN_TERM，不崩', () => {
  const output = compose({ selection: [{ termId: 'subject.nobody', axis: 'subject' }] }, MINI)
  assert.equal(output.positive, '')
  assert.equal(output.warnings.filter((row) => row.code === 'UNKNOWN_TERM').length, 1)
})

test('warning 文案是人话，且说得清是哪两个词', () => {
  const output = compose({ selection: pick('subject.girl', 'subject.boy') }, MINI)
  const line = describeWarning(output.warnings[0], MINI)
  assert.ok(line.includes('少女') && line.includes('少年'), `实际文案：${line}`)
})

test('默认值就是契约里写的那三个', () => {
  assert.equal(COMPOSE_DEFAULTS.weightSyntax, 'a1111')
  assert.equal(COMPOSE_DEFAULTS.dedupe, true)
  assert.equal(COMPOSE_DEFAULTS.maxChars, 1500)
})

/* ── 配方卡往返 ───────────────────────────────────────────── */

const CARD: PromptRecipe = {
  schema: RECIPE_SCHEMA,
  id: 'r_test01',
  name: '黄昏教室侧光',
  selection: [
    { termId: 'subject.girl', axis: 'subject', weight: 1 },
    { termId: 'lighting.neon', axis: 'lighting', weight: 1.1 }
  ],
  freeText: '校服，微微侧头',
  negative: [{ termId: 'style.anime', axis: 'style', weight: 1 }],
  negativeFreeText: '',
  createdAt: '2026-11-25T10:00:00Z',
  stats: { uses: 0, liked: false }
}

test('配方卡 export → import → export 逐字节等价', () => {
  const once = exportRecipe(CARD)
  const twice = exportRecipe(importRecipe(once))
  assert.equal(twice, once)
})

test('不认识的版本 / 坏 JSON 要明确报错', () => {
  assert.throws(() => importRecipe('不是 json'), /JSON/)
  assert.throws(() => importRecipe(JSON.stringify({ ...CARD, schema: 'someone-else/9' })), /版本/)
  assert.throws(() => importRecipe(JSON.stringify({ ...CARD, selection: 'x' })), /数组/)
})

test('缺 schema 也要报错（不许当"老版本"猜）', () => {
  const broken = { ...CARD } as Record<string, unknown>
  delete broken.schema
  assert.throws(() => importRecipe(JSON.stringify(broken)), /schema/)
})
