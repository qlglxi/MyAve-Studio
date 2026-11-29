import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyPromptPatch } from '../workflow-prompt'

/**
 * 提示词注入的自检（P5-T04 最后一厘米）。
 *
 * 这件事的风险全在"猜错节点"上：把负向写进正向，图直接毁掉，用户还看不出为什么。
 * 所以这里的重点不是"能不能写进去"，是**找不到就报错、绝不猜**。
 */

/** 一份典型的 API 格式图：KSampler 用连线指向两个 CLIPTextEncode */
function graphFixture(): Record<string, unknown> {
  return {
    3: { class_type: 'KSampler', inputs: { seed: 42, positive: ['6', 0], negative: ['7', 0], model: ['4', 0] } },
    4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'anything-v5.safetensors' } },
    6: { class_type: 'CLIPTextEncode', inputs: { text: '旧的正向', clip: ['4', 1] } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: '旧的负向', clip: ['4', 1] } },
    9: { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'MyAve' } }
  }
}

test('顺着 sampler 的连线，把正负写进各自的文本节点', () => {
  const graph = graphFixture()
  const result = applyPromptPatch(graph, { positive: '1girl, smile', negative: 'lowres' })
  assert.equal(result.ok, true)
  if (!result.ok) return

  const nodes = result.graph as Record<string, { inputs: Record<string, unknown> }>
  assert.equal(nodes['6'].inputs.text, '1girl, smile')
  assert.equal(nodes['7'].inputs.text, 'lowres')
  assert.deepEqual(result.changed, { positive: true, negative: true })
  assert.equal(result.targets.positive, '6')
  assert.equal(result.targets.negative, '7')
})

test('不改入参：传进去的图仍然是原样（提交失败要能重试）', () => {
  const graph = graphFixture()
  const result = applyPromptPatch(graph, { positive: '新的' })
  assert.equal(result.ok, true)
  const original = graph as Record<string, { inputs: Record<string, unknown> }>
  assert.equal(original['6'].inputs.text, '旧的正向', '入参被就地改了')
})

test('只给正向时，负向一个字都不动', () => {
  const result = applyPromptPatch(graphFixture(), { positive: '只改正面' })
  assert.equal(result.ok, true)
  if (!result.ok) return
  const nodes = result.graph as Record<string, { inputs: Record<string, unknown> }>
  assert.equal(nodes['7'].inputs.text, '旧的负向')
  assert.equal(result.changed.negative, false)
})

test('除 text 之外的字段一律不碰（种子 / 模型 / 文件名）', () => {
  const result = applyPromptPatch(graphFixture(), { positive: 'x' })
  assert.equal(result.ok, true)
  if (!result.ok) return
  const nodes = result.graph as Record<string, { inputs: Record<string, unknown> }>
  assert.equal(nodes['3'].inputs.seed, 42)
  assert.equal(nodes['4'].inputs.ckpt_name, 'anything-v5.safetensors')
  assert.equal(nodes['9'].inputs.filename_prefix, 'MyAve')
})

test('没有文本节点 → 报错，不静默提交', () => {
  const bare = {
    3: { class_type: 'KSampler', inputs: { seed: 1, positive: ['99', 0] } },
    4: { class_type: 'CheckpointLoaderSimple', inputs: {} }
  }
  const result = applyPromptPatch(bare, { positive: 'x' })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.error, /CLIPTextEncode/)
})

test('有文本节点但采样器没接连线 → 报错，不按顺序猜', () => {
  const ambiguous = {
    3: { class_type: 'KSampler', inputs: { seed: 1 } },
    6: { class_type: 'CLIPTextEncode', inputs: { text: '甲' } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: '乙' } }
  }
  const result = applyPromptPatch(ambiguous, { positive: 'x' })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.error, /2 个文本节点/)
})

test('全图只有一个文本节点且只改正向 → 落到它上面（这种情况猜得准）', () => {
  const single = {
    3: { class_type: 'KSampler', inputs: { seed: 1 } },
    6: { class_type: 'CLIPTextEncode', inputs: { text: '旧的' } }
  }
  const result = applyPromptPatch(single, { positive: '新的' })
  assert.equal(result.ok, true)
  if (!result.ok) return
  const nodes = result.graph as Record<string, { inputs: Record<string, unknown> }>
  assert.equal(nodes['6'].inputs.text, '新的')
})

test('正负都是空的 → 直接报错，不白跑一趟', () => {
  const result = applyPromptPatch(graphFixture(), { positive: '   ', negative: '' })
  assert.equal(result.ok, false)
})

test('KSamplerAdvanced 这种带前缀的采样器也认', () => {
  const advanced = {
    3: { class_type: 'KSamplerAdvanced', inputs: { positive: ['6', 0], negative: ['7', 0] } },
    6: { class_type: 'CLIPTextEncode', inputs: { text: 'a' } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: 'b' } }
  }
  const result = applyPromptPatch(advanced, { positive: 'P', negative: 'N' })
  assert.equal(result.ok, true)
  if (!result.ok) return
  const nodes = result.graph as Record<string, { inputs: Record<string, unknown> }>
  assert.equal(nodes['6'].inputs.text, 'P')
  assert.equal(nodes['7'].inputs.text, 'N')
})
