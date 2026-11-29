/**
 * 工作流设计的自检。
 *
 * 重点是规格第 8 节的两条验收标准：
 *   · 8-2「表单任意合法组合都不会产生非法工作流」→ validateDesign 的失败用例
 *   · 8-3「内核升级或模板重新导出后，参数注入依然有效」→ **换 id、换顺序之后仍能找到节点**
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  ROLE_PREFIX,
  SAMPLER_WHITELIST,
  SCHEDULER_WHITELIST,
  applyDesign,
  buildWorkflow,
  defaultDesign,
  describeCoverage,
  locateRoles,
  randomSeed,
  readDesign,
  resolveSize,
  sizeChoicesFor,
  validateDesign
} from '../workflow-design'

function design(overrides: Record<string, unknown> = {}) {
  return {
    ...defaultDesign(),
    checkpoint: 'sd15.safetensors',
    positive: '1girl, solo',
    negative: 'lowres',
    ...overrides
  }
}

/* ── 生成 ─────────────────────────────────────────────── */

test('buildWorkflow 生成规格 3.1 的七个节点，每个都带角色标记', () => {
  const graph = buildWorkflow(design())
  const nodes = Object.values(graph)
  assert.equal(nodes.length, 7)

  const classes = nodes.map((node) => (node as { class_type: string }).class_type).sort()
  assert.deepEqual(classes, [
    'CLIPTextEncode',
    'CLIPTextEncode',
    'CheckpointLoaderSimple',
    'EmptyLatentImage',
    'KSampler',
    'SaveImage',
    'VAEDecode'
  ])

  for (const node of nodes) {
    const title = (node as { _meta: { title: string } })._meta.title
    assert.ok(title.startsWith(ROLE_PREFIX), `节点少了角色标记：${title}`)
  }
})

test('buildWorkflow 的连线指向正确的上游', () => {
  const graph = buildWorkflow(design({ width: 512, height: 768, batch: 2, steps: 24, cfg: 6 })) as Record<
    string,
    { inputs: Record<string, unknown> }
  >
  // 采样器吃模型 + 正负 + 潜空间
  assert.deepEqual(graph['5'].inputs.model, ['1', 0])
  assert.deepEqual(graph['5'].inputs.positive, ['2', 0])
  assert.deepEqual(graph['5'].inputs.negative, ['3', 0])
  assert.deepEqual(graph['5'].inputs.latent_image, ['4', 0])
  assert.equal(graph['5'].inputs.steps, 24)
  assert.equal(graph['5'].inputs.cfg, 6)
  // 解码吃采样结果 + 模型自带的 VAE（第 3 个输出）
  assert.deepEqual(graph['6'].inputs.samples, ['5', 0])
  assert.deepEqual(graph['6'].inputs.vae, ['1', 2])
  // 画布
  assert.equal(graph['4'].inputs.width, 512)
  assert.equal(graph['4'].inputs.height, 768)
  assert.equal(graph['4'].inputs.batch_size, 2)
})

/* ── 定位（规矩一：不按节点 id） ─────────────────────────── */

test('生成的图能被自己认全七个角色', () => {
  const graph = buildWorkflow(design())
  const roles = locateRoles(graph)
  assert.equal(Object.keys(roles).length, 7)
  const coverage = describeCoverage(graph)
  assert.equal(coverage.found, 7)
  assert.equal(coverage.total, 7)
})

test('节点 id 全换、顺序打乱，仍然认得出来（规格 8-3）', () => {
  const original = buildWorkflow(design()) as Record<string, Record<string, unknown>>
  // 模拟 ComfyUI 重新保存：id 变成 17/42/3/88/9/64/21，键顺序也反过来
  const remap: Record<string, string> = { '1': '17', '2': '42', '3': '3', '4': '88', '5': '9', '6': '64', '7': '21' }
  const rewritten: Record<string, unknown> = {}
  for (const [oldId, node] of Object.entries(original).reverse()) {
    const copy = JSON.parse(JSON.stringify(node)) as { inputs: Record<string, unknown> }
    // 连线里的 id 也要跟着换
    for (const [key, value] of Object.entries(copy.inputs)) {
      if (Array.isArray(value) && typeof value[0] === 'string' && remap[value[0]]) {
        copy.inputs[key] = [remap[value[0]], value[1]]
      }
    }
    rewritten[remap[oldId]] = copy
  }

  const roles = locateRoles(rewritten)
  assert.equal(roles.checkpoint, '17')
  assert.equal(roles.positive, '42')
  assert.equal(roles.negative, '3')
  assert.equal(roles.latent, '88')
  assert.equal(roles.sampler, '9')
  assert.equal(roles.decode, '64')
  assert.equal(roles.save, '21')

  // 换成新 id 之后注入依然生效
  const result = applyDesign(rewritten, design({ steps: 33, cfg: 5 }))
  assert.equal(result.ok, true)
  const sampler = (result.graph['9'] as { inputs: Record<string, unknown> }).inputs
  assert.equal(sampler.steps, 33)
  assert.equal(sampler.cfg, 5)
  // 原来那份没被就地改
  assert.equal((rewritten['9'] as { inputs: Record<string, unknown> }).inputs.steps, 20)
})

test('没有角色标记时，正负文本节点靠 sampler 连线判定，不按顺序猜', () => {
  // 故意把负向放在 id 更小的位置：按 id 排序猜的话会判反
  const graph: Record<string, unknown> = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'a.safetensors' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'NEGATIVE', clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: 'POSITIVE', clip: ['1', 1] } },
    '4': { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
    '5': {
      class_type: 'KSampler',
      inputs: {
        seed: 1,
        steps: 20,
        cfg: 7,
        sampler_name: 'euler',
        scheduler: 'normal',
        denoise: 1,
        model: ['1', 0],
        positive: ['3', 0],
        negative: ['2', 0],
        latent_image: ['4', 0]
      }
    },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': { class_type: 'SaveImage', inputs: { filename_prefix: 'x', images: ['6', 0] } }
  }

  const roles = locateRoles(graph)
  assert.equal(roles.positive, '3')
  assert.equal(roles.negative, '2')

  const result = applyDesign(graph, design({ positive: 'NEW_POS', negative: 'NEW_NEG' }))
  assert.equal((result.graph['3'] as { inputs: { text: string } }).inputs.text, 'NEW_POS')
  assert.equal((result.graph['2'] as { inputs: { text: string } }).inputs.text, 'NEW_NEG')
})

test('找不到采样器连线时，正负留空而不是乱猜', () => {
  const graph: Record<string, unknown> = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'a.safetensors' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'A', clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: 'B', clip: ['1', 1] } }
  }
  const roles = locateRoles(graph)
  assert.equal(roles.positive, undefined)
  assert.equal(roles.negative, undefined)
  // 但 checkpoint 只有一个，认得出
  assert.equal(roles.checkpoint, '1')
})

/* ── 注入 ─────────────────────────────────────────────── */

test('applyDesign 只改表单覆盖的字段，别的节点一个字节不动', () => {
  const graph = buildWorkflow(design()) as Record<string, unknown>
  // 塞一个用户自己的 LoRA 链和一步放大，模拟"精心调过的工作流"
  graph['50'] = { class_type: 'LoraLoader', inputs: { lora_name: 'my.safetensors', strength_model: 0.8 } }
  graph['51'] = { class_type: 'ImageUpscaleWithModel', inputs: { upscale_model: 'x' } }
  const before = JSON.parse(JSON.stringify(graph))

  const result = applyDesign(graph, design({ steps: 30, width: 512, height: 512, batch: 3 }))
  assert.equal(result.ok, true)
  assert.equal(result.applied.checkpoint, true)
  assert.equal(result.applied.positive, true)
  assert.equal(result.applied.negative, true)
  assert.equal(result.applied.latent, true)
  assert.equal(result.applied.sampler, true)

  assert.deepEqual(result.graph['50'], before['50'])
  assert.deepEqual(result.graph['51'], before['51'])
  assert.deepEqual(graph, before, '入参不该被就地修改')
})

test('applyDesign 缺关键节点时如实报缺，不返回成功', () => {
  const graph: Record<string, unknown> = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'a.safetensors' } }
  }
  const result = applyDesign(graph, design())
  assert.equal(result.ok, false)
  assert.ok(result.missing.positive, '应该指出缺正向节点')
  assert.ok(result.missing.sampler, '应该指出缺采样器')
})

test('applyDesign 的返回是新对象，原图能拿回去重试', () => {
  const graph = buildWorkflow(design())
  const first = applyDesign(graph, design({ positive: 'A' }))
  const second = applyDesign(graph, design({ positive: 'B' }))
  assert.equal((first.graph['2'] as { inputs: { text: string } }).inputs.text, 'A')
  assert.equal((second.graph['2'] as { inputs: { text: string } }).inputs.text, 'B')
})

/* ── 反读 ─────────────────────────────────────────────── */

test('readDesign 能把自己生成的图读回来（往返一致）', () => {
  const params = design({ width: 832, height: 1216, preset: 'portrait', steps: 28, cfg: 5.5, seed: 12345 })
  const back = readDesign(buildWorkflow(params))
  assert.equal(back.checkpoint, 'sd15.safetensors')
  assert.equal(back.positive, '1girl, solo')
  assert.equal(back.negative, 'lowres')
  assert.equal(back.width, 832)
  assert.equal(back.height, 1216)
  assert.equal(back.steps, 28)
  assert.equal(back.cfg, 5.5)
  assert.equal(back.seed, 12345)
  assert.equal(back.seedFixed, true)
})

test('readDesign 对认不出的图返回空对象，不填默认值', () => {
  assert.deepEqual(readDesign({}), {})
})

/* ── 校验（规格 8-2） ──────────────────────────────────── */

test('合法参数通过校验', () => {
  const check = validateDesign(design())
  assert.equal(check.ok, true, check.errors.join(';'))
  assert.equal(check.errors.length, 0)
})

test('宽高不是 8 的倍数 → 拦住', () => {
  const check = validateDesign(design({ width: 513, height: 512 }))
  assert.equal(check.ok, false)
  assert.ok(check.errors.some((line) => line.includes('8 的倍数')))
})

test('张数越界 → 拦住', () => {
  assert.equal(validateDesign(design({ batch: 0 })).ok, false)
  assert.equal(validateDesign(design({ batch: 5 })).ok, false)
  assert.equal(validateDesign(design({ batch: 2 })).ok, true)
})

test('步数超出硬限 → 拦住；落在软区间外 → 只提醒', () => {
  assert.equal(validateDesign(design({ steps: 0 })).ok, false)
  assert.equal(validateDesign(design({ steps: 200 })).ok, false)

  const slow = validateDesign(design({ steps: 60 }))
  assert.equal(slow.ok, true, '60 步能跑，不该拦')
  assert.ok(slow.warnings.some((line) => line.includes('步数')))
})

test('CFG 超出硬限 → 拦住；偏了 → 只提醒', () => {
  assert.equal(validateDesign(design({ cfg: 0 })).ok, false)
  assert.equal(validateDesign(design({ cfg: 50 })).ok, false)

  const odd = validateDesign(design({ cfg: 15 }))
  assert.equal(odd.ok, true)
  assert.ok(odd.warnings.some((line) => line.includes('CFG')))
})

test('采样器 / 调度器不在白名单 → 拦住，并列出可用的', () => {
  const sampler = validateDesign(design({ sampler: 'made_up_sampler' }))
  assert.equal(sampler.ok, false)
  assert.ok(sampler.errors.some((line) => line.includes('采样器') && line.includes('euler')))

  const scheduler = validateDesign(design({ scheduler: 'nope' }))
  assert.equal(scheduler.ok, false)
  assert.ok(scheduler.errors.some((line) => line.includes('调度器')))

  // 白名单里的每个值都得能过
  for (const name of SAMPLER_WHITELIST) {
    assert.equal(validateDesign(design({ sampler: name })).ok, true, `采样器 ${name} 该能过`)
  }
  for (const name of SCHEDULER_WHITELIST) {
    assert.equal(validateDesign(design({ scheduler: name })).ok, true, `调度器 ${name} 该能过`)
  }
})

test('没选模型 → 拦住（不猜默认模型名）', () => {
  const check = validateDesign(design({ checkpoint: '  ' }))
  assert.equal(check.ok, false)
  assert.ok(check.errors.some((line) => line.includes('模型')))
})

test('提示词过长只提醒不拦（77 token 换算不成字符数）', () => {
  const check = validateDesign(design({ positive: 'a'.repeat(1300) }))
  assert.equal(check.ok, true)
  assert.ok(check.warnings.some((line) => line.includes('77 token')))
})

test('大批量 / 超大尺寸给显存提醒但仍放行', () => {
  const check = validateDesign(design({ width: 1536, height: 1536, batch: 4 }))
  assert.equal(check.ok, true)
  assert.ok(check.warnings.length >= 2)
})

/* ── 尺寸预设 ─────────────────────────────────────────── */

test('sizeChoicesFor 按档位给三档，全是 8 的倍数', () => {
  for (const tier of ['none', 'low', 'mid', 'high'] as const) {
    const choices = sizeChoicesFor(tier)
    assert.equal(choices.length, 3)
    assert.deepEqual(
      choices.map((item) => item.preset),
      ['square', 'portrait', 'landscape']
    )
    for (const item of choices) {
      assert.equal(item.width % 8, 0, `${tier} ${item.label} 宽不是 8 的倍数`)
      assert.equal(item.height % 8, 0, `${tier} ${item.label} 高不是 8 的倍数`)
    }
  }
  // 低档不该给 1024 级别
  assert.ok(sizeChoicesFor('low').every((item) => item.width <= 768))
  assert.ok(sizeChoicesFor('high').some((item) => item.width >= 1024))
})

test('resolveSize：预设取值、custom 用裸数字', () => {
  assert.deepEqual(resolveSize({ preset: 'square', width: 1, height: 1 }, 'low'), { width: 512, height: 512 })
  assert.deepEqual(resolveSize({ preset: 'custom', width: 448, height: 640 }, 'high'), { width: 448, height: 640 })
})

/* ── 种子 ─────────────────────────────────────────────── */

test('randomSeed 落在 64 位无符号范围内', () => {
  for (let i = 0; i < 50; i += 1) {
    const seed = randomSeed()
    assert.ok(Number.isInteger(seed))
    assert.ok(seed >= 0)
    assert.ok(seed < 0x1000000000000)
  }
})
