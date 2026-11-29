import assert from 'node:assert/strict'
import { test } from 'node:test'
import { candidateInstallPaths, detectComfyUiInstallation } from '../detect'

/**
 * 本机 ComfyUI 安装探测（P5-T01 step 2）。
 *
 * 为什么这条要单独测：**"没在跑"与"没装"是两件事**。
 * 只凭连不上 8188 就告诉用户"你没装"，是在说假话；这里钉住"装没装"的判定只看目录与文件。
 */

test('Windows 候选路径：包含 LOCALAPPDATA\\Programs 与 Program Files，且没有空路径', () => {
  const paths = candidateInstallPaths({
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', ProgramFiles: 'C:\\Program Files' }
  })
  assert.ok(paths.some((path) => path.includes('AppData\\Local\\Programs')))
  assert.ok(paths.some((path) => path.includes('Program Files')))
  assert.ok(paths.every((path) => path !== ''), '不许出现空路径')
})

test('macOS / Linux 也有候选（不是只考虑 Windows）', () => {
  const mac = candidateInstallPaths({ platform: 'darwin', env: { HOME: '/Users/me' } })
  assert.ok(mac.some((path) => path.includes('ComfyUI.app')))
  const linux = candidateInstallPaths({ platform: 'linux', env: { HOME: '/home/me' } })
  assert.ok(linux.some((path) => path.includes('ComfyUI')))
})

test('命中第一个存在的路径就返回，并记下检查过哪些', () => {
  const options = { platform: 'win32' as const, env: { LOCALAPPDATA: 'C:\\L', ProgramFiles: 'C:\\PF' } }
  const first = candidateInstallPaths(options)[0]

  const found = detectComfyUiInstallation({ ...options, exists: (path) => path === first })
  assert.equal(found.installed, true)
  assert.equal(found.path, first)
  assert.deepEqual(found.checked, [first])
})

test('一个候选都不存在 → 没装（不猜、不抛错）', () => {
  const options = { platform: 'win32' as const, env: { LOCALAPPDATA: 'C:\\L', ProgramFiles: 'C:\\PF' } }
  const missing = detectComfyUiInstallation({ ...options, exists: () => false })
  assert.equal(missing.installed, false)
  assert.equal(missing.path, null)
  assert.equal(missing.checked.length, candidateInstallPaths(options).length)
})

test('存在性检查抛错（权限等）时跳过该候选，继续看下一个', () => {
  const options = { platform: 'win32' as const, env: { LOCALAPPDATA: 'C:\\L', ProgramFiles: 'C:\\PF' } }
  const candidates = candidateInstallPaths(options)
  const target = candidates[1]
  const result = detectComfyUiInstallation({
    ...options,
    exists: (path) => {
      if (path === candidates[0]) throw new Error('权限不足')
      return path === target
    }
  })
  assert.equal(result.installed, true)
  assert.equal(result.path, target)
})
