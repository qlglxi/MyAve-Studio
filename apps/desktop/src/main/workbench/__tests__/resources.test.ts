import assert from 'node:assert/strict'
import { test } from 'node:test'
import { probeResources } from '../resources'
import { resourceDirectoryOf } from '@shared/workbench'

/**
 * 资源目录探测（P5-T06 剩余）。
 *
 * 钉住三件：路径只从安装目录推导（不扫盘）、缺目录时文案要说清"应该在哪"、
 * 永远有一行"模型不随包分发"。允许"不知道"——但不许猜。
 */

test('路径推导：只认安装目录下的两个常见落点，尾斜杠要先削掉', () => {
  assert.equal(resourceDirectoryOf('C:\\AI\\ComfyUI', 'models'), 'C:\\AI\\ComfyUI\\models')
  assert.equal(resourceDirectoryOf('C:\\AI\\ComfyUI\\', 'models'), 'C:\\AI\\ComfyUI\\models')
  assert.equal(
    resourceDirectoryOf('/opt/ComfyUI', 'workflows'),
    '/opt/ComfyUI/user/default/workflows'
  )
  assert.equal(resourceDirectoryOf(null, 'models'), null)
  assert.equal(resourceDirectoryOf('   ', 'models'), null)
})

test('两个目录都在：报路径与文件数', () => {
  const resources = probeResources('C:\\AI\\ComfyUI', {
    exists: () => true,
    count: (path) => (path.endsWith('models') ? 42 : 3)
  })
  assert.equal(resources.models?.exists, true)
  assert.equal(resources.models?.fileCount, 42)
  assert.equal(resources.workflows?.fileCount, 3)
  assert.ok(resources.lines.some((line) => line.includes('42 个文件')))
  assert.ok(resources.lines.some((line) => line.includes('3 个文件')))
})

test('模型目录缺了：文案说清"不存在"并给该看哪，不假装有', () => {
  const resources = probeResources('C:\\AI\\ComfyUI', {
    exists: (path) => !path.endsWith('models'),
    count: () => 0
  })
  assert.equal(resources.models?.exists, false)
  assert.equal(resources.models?.fileCount, null, '不存在就不该有文件数')
  assert.ok(resources.lines.some((line) => line.includes('模型目录不存在')))
  assert.ok(resources.lines.some((line) => line.includes('工作流目录：')))
})

test('没有安装目录：三个都 null，且文案承认"推不出来"', () => {
  const resources = probeResources(null, { exists: () => true, count: () => 0 })
  assert.equal(resources.installPath, null)
  assert.equal(resources.models, null)
  assert.equal(resources.workflows, null)
  assert.ok(resources.lines.some((line) => line.includes('还没找到 ComfyUI 的安装目录')))
})

test('不管哪种情况，都要有一行"模型权重不随本软件分发"', () => {
  for (const path of [null, 'C:\\AI\\ComfyUI']) {
    const resources = probeResources(path, { exists: () => false, count: () => null })
    assert.ok(
      resources.lines.some((line) => line.includes('模型权重不随本软件分发')),
      `${String(path)} 少了那句提示`
    )
  }
})
