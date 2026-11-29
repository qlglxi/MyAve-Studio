/**
 * checkpoint 清单的自检。
 *
 * 这块的价值在"提示对不对"：拿不到清单的四种原因（内核没给 / 目录在但空 / 目录不在 /
 * 不知道装在哪）对应四种完全不同的下一步动作，混成一句"没找到模型"就等于没说。
 * 所以 `mergeCheckpointSources` 的每个分支都要钉住。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  CHECKPOINT_LIST_LIMIT,
  checkpointsFromObjectInfo,
  filterCheckpointFiles
} from '../workbench'
import { checkpointsDirectoryOf, mergeCheckpointSources, scanCheckpointDirectory } from '../../main/workbench/models'

/* ── 从 /object_info 解析 ─────────────────────────────── */

test('单节点定义的形状能抠出 ckpt_name 清单', () => {
  const root = {
    CheckpointLoaderSimple: {
      input: {
        required: {
          ckpt_name: [['v1-5-pruned.safetensors', 'SDXL/base.safetensors'], { tooltip: 'x' }]
        }
      }
    }
  }
  assert.deepEqual(checkpointsFromObjectInfo(root), ['SDXL/base.safetensors', 'v1-5-pruned.safetensors'])
})

test('直接传内层（没有节点名那层）也能抠出来', () => {
  const inner = { input: { required: { ckpt_name: [['a.safetensors']] } } }
  assert.deepEqual(checkpointsFromObjectInfo(inner), ['a.safetensors'])
})

test('形状不对时返回 null，而不是空数组', () => {
  // 空数组会被误解成"内核说没有模型"，null 才是"没问到"
  assert.equal(checkpointsFromObjectInfo({}), null)
  assert.equal(checkpointsFromObjectInfo({ CheckpointLoaderSimple: {} }), null)
  assert.equal(checkpointsFromObjectInfo({ CheckpointLoaderSimple: { input: { required: {} } } }), null)
  assert.equal(checkpointsFromObjectInfo({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [[], {}] } } } }), null)
  assert.equal(checkpointsFromObjectInfo(null), null)
  assert.equal(checkpointsFromObjectInfo('nope'), null)
})

test('清单里的非字符串和空串会被剔掉', () => {
  const root = {
    CheckpointLoaderSimple: { input: { required: { ckpt_name: [['real.safetensors', '', '   ', 42, null]] } } }
  }
  assert.deepEqual(checkpointsFromObjectInfo(root), ['real.safetensors'])
})

/* ── 文件过滤 ─────────────────────────────────────────── */

test('只保留模型类扩展名', () => {
  const files = [
    'a.safetensors',
    'b.ckpt',
    'c.pt',
    'd.pth',
    'e.gguf',
    'f.sft',
    'README.md',
    'notes.txt',
    'config.json',
    'thumb.PNG'
  ]
  assert.deepEqual(filterCheckpointFiles(files), ['a.safetensors', 'b.ckpt', 'c.pt', 'd.pth', 'e.gguf', 'f.sft'])
})

test('完全相同的重复项会被去掉，顺序按名字不区分大小写', () => {
  const files = ['zeta.safetensors', 'Alpha.safetensors', 'beta.safetensors', 'zeta.safetensors']
  assert.deepEqual(filterCheckpointFiles(files), ['Alpha.safetensors', 'beta.safetensors', 'zeta.safetensors'])
})

test('大小写不同算两个文件（Linux 上确实能并存，不能替用户合并）', () => {
  assert.equal(filterCheckpointFiles(['a.safetensors', 'A.safetensors']).length, 2)
})

test('超过上限会被截断（不能把几万行喂给下拉框）', () => {
  const many = Array.from({ length: CHECKPOINT_LIST_LIMIT + 50 }, (_, index) => `m${String(index).padStart(4, '0')}.safetensors`)
  assert.equal(filterCheckpointFiles(many).length, CHECKPOINT_LIST_LIMIT)
})

/* ── 扫目录 ───────────────────────────────────────────── */

const INSTALL = 'D:\\ComfyUI'

test('checkpointsDirectoryOf 拼在 models 下面', () => {
  assert.equal(checkpointsDirectoryOf(INSTALL), 'D:\\ComfyUI\\models\\checkpoints')
  assert.equal(checkpointsDirectoryOf(null), null)
  assert.equal(checkpointsDirectoryOf('   '), null)
  assert.equal(checkpointsDirectoryOf('/opt/ComfyUI'), '/opt/ComfyUI/models/checkpoints')
})

test('扫目录只留模型文件；目录读不到时 found=false', () => {
  const found = scanCheckpointDirectory(INSTALL, { list: () => ['x.safetensors', 'readme.md'] })
  assert.deepEqual(found.files, ['x.safetensors'])
  assert.equal(found.found, true)
  assert.equal(found.directory, 'D:\\ComfyUI\\models\\checkpoints')

  const missing = scanCheckpointDirectory(INSTALL, { list: () => null })
  assert.deepEqual(missing.files, [])
  assert.equal(missing.found, false)
})

/* ── 合并（提示文案的分水岭） ───────────────────────────── */

test('内核给了清单 → 用内核的，不提目录', () => {
  const merged = mergeCheckpointSources(['a.safetensors'], { files: ['b.safetensors'], directory: 'X', found: true })
  assert.equal(merged.source, 'kernel')
  assert.deepEqual(merged.files, ['a.safetensors'])
  assert.equal(merged.note, null, '内核来源不该有额外说明')
})

test('内核没给、目录有 → 用目录的，并说明"启动后再刷更准"', () => {
  const merged = mergeCheckpointSources(null, { files: ['b.safetensors'], directory: 'X', found: true })
  assert.equal(merged.source, 'directory')
  assert.deepEqual(merged.files, ['b.safetensors'])
  assert.equal(merged.directory, 'X')
  assert.ok(merged.note?.includes('更准'))
})

test('内核给了空清单（真的一个模型都没有）→ 不回退目录，按"目录在但空"说', () => {
  // 空数组是有效答案：内核说没有模型。此时走"目录在但里面没文件"的分支
  const merged = mergeCheckpointSources([], { files: [], directory: 'D:\\ComfyUI\\models\\checkpoints', found: true })
  assert.equal(merged.source, 'none')
  assert.equal(merged.files.length, 0)
  assert.ok(merged.note?.includes('没有可用的模型文件'))
  assert.ok(merged.note?.includes('models\\checkpoints') || merged.note?.includes('checkpoints'))
})

test('目录不在 → 提示去找安装目录，并允许手填', () => {
  const merged = mergeCheckpointSources(null, { files: [], directory: 'D:\\ComfyUI\\models\\checkpoints', found: false })
  assert.equal(merged.source, 'none')
  assert.ok(merged.note?.includes('找不到模型目录'))
  assert.ok(merged.note?.includes('手填'))
})

test('连安装目录都不知道 → 提示先重新检测', () => {
  const merged = mergeCheckpointSources(null, { files: [], directory: null, found: false })
  assert.equal(merged.source, 'none')
  assert.ok(merged.note?.includes('重新检测'))
})
