import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ALLOWED_EXTERNAL_URLS,
  COMFYUI_DEFAULT_ENDPOINT,
  COMFYUI_OFFICIAL_DOWNLOAD,
  WORKBENCH_STATE_TEXT,
  describeWorkbenchProbe,
  describeDevice,
  gpuTier,
  validateWorkflow
} from '../workbench'
import type { WorkbenchProbe } from '../workbench'

/**
 * AI 工作台的自检（P5-T01 / T02）。
 *
 * 钉三件事：
 *   1. **四种状态都有话说**（任务书：未就绪不许白屏）；
 *   2. 外部链接只有**官方那一个**（不带第三方镜像 / 安装包）；
 *   3. "装没装"的探测：常见目录命中就算装过；一个都没有就是没装 —— 且不猜。
 */

const probe = (patch: Partial<WorkbenchProbe> = {}): WorkbenchProbe => ({
  state: 'ready',
  detail: 'HTTP 200，服务在跑',
  latencyMs: 12,
  version: '0.3.40',
  devices: 1,
  endpoint: COMFYUI_DEFAULT_ENDPOINT,
  installed: true,
  installPath: 'C:\\Users\\me\\AppData\\Local\\Programs\\ComfyUI',
  ...patch
})

test('四种状态都有标题、提示，且只有 ready 允许提交任务', () => {
  const states = ['ready', 'not-running', 'not-installed', 'error'] as const
  for (const state of states) {
    const text = WORKBENCH_STATE_TEXT[state]
    assert.ok(text.title.length > 0, `${state} 缺标题`)
    assert.ok(text.hint.length > 0, `${state} 缺提示`)
  }
  assert.equal(WORKBENCH_STATE_TEXT.ready.canStartTask, true)
  assert.equal(WORKBENCH_STATE_TEXT['not-running'].canStartTask, false)
  assert.equal(WORKBENCH_STATE_TEXT['not-installed'].canStartTask, false)
  assert.equal(WORKBENCH_STATE_TEXT.error.canStartTask, false)
})

test('一句话结论带上"装在哪"，便于主人核对', () => {
  const line = describeWorkbenchProbe(probe())
  assert.ok(line.includes('ComfyUI 已就绪'))
  assert.ok(line.includes('本机安装'))
  assert.ok(line.includes('ComfyUI'))
  const notInstalled = describeWorkbenchProbe(probe({ state: 'not-installed', installed: false, installPath: null }))
  assert.ok(notInstalled.includes('还没装'))
  assert.equal(notInstalled.includes('本机安装'), false)
})

test('外部链接白名单：只有官方下载页一个地址', () => {
  assert.equal(ALLOWED_EXTERNAL_URLS.length, 1)
  assert.equal(ALLOWED_EXTERNAL_URLS[0], COMFYUI_OFFICIAL_DOWNLOAD)
  assert.ok(COMFYUI_OFFICIAL_DOWNLOAD.startsWith('https://www.comfy.org/'), '必须是官方域名')
  assert.equal(COMFYUI_DEFAULT_ENDPOINT, 'http://127.0.0.1:8188')
})


test('工作流校验：只认 API 格式（节点带 class_type），界面格式要明确拒绝', () => {
  const api = JSON.stringify({
    '3': { class_type: 'KSampler', inputs: { seed: 1 } },
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'x.safetensors' } }
  })
  const ok = validateWorkflow(api)
  assert.equal(ok.ok, true)
  if (ok.ok) assert.equal(ok.nodeCount, 2)

  const ui = JSON.stringify({ last_node_id: 3, nodes: [{ id: 1, type: 'KSampler' }] })
  const uiResult = validateWorkflow(ui)
  assert.equal(uiResult.ok, false, '界面格式（nodes 数组）不是 API 格式，要拒绝')
  if (!uiResult.ok) assert.ok(uiResult.error.includes('class_type'))

  assert.equal(validateWorkflow('{bad json').ok, false)
  assert.equal(validateWorkflow('[]').ok, false)
  assert.equal(validateWorkflow('{}').ok, false)
})


test('GPU 档位：按最大显存粗分四档，没有设备算 none', () => {
  const mk = (vramTotalMb: number | null) => ({ name: 'x', type: 'cuda', vramTotalMb, vramFreeMb: null })
  assert.equal(gpuTier([]), 'none')
  assert.equal(gpuTier([mk(null)]), 'none', '拿不到显存就不猜')
  assert.equal(gpuTier([mk(2048)]), 'low')
  assert.equal(gpuTier([mk(4096)]), 'mid', '4GB 属于主流档（含边界）')
  assert.equal(gpuTier([mk(8192)]), 'mid', '8GB 仍算主流档（含边界）')
  assert.equal(gpuTier([mk(12288)]), 'high')
  // 多卡取最大那张
  assert.equal(gpuTier([mk(2048), mk(16384)]), 'high')
})

test('设备显示：有显存就写出来，没有就写显存未知', () => {
  assert.equal(
    describeDevice({ name: 'NVIDIA RTX 3060', type: 'cuda', vramTotalMb: 12288, vramFreeMb: 6144 }),
    'NVIDIA RTX 3060 · 12.0 GB 显存（空闲 6.0 GB）'
  )
  assert.equal(
    describeDevice({ name: 'CPU', type: 'cpu', vramTotalMb: null, vramFreeMb: null }),
    'CPU · 显存未知'
  )
})
