import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { configuredInstallation, normalizePickedRoot, resolveInstalledLaunch, resourceRoot, saveInstallation } from '../installation'

test('selected standalone root persists and resolves the same install and shared models', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'myave-comfy-'))
  try {
    const root = join(fixture, 'ComfyUI-Installs', 'ComfyUI')
    const script = join(root, 'ComfyUI', 'main.py')
    const python = join(root, 'standalone-env', 'python.exe')
    const shared = join(fixture, 'ComfyUI-Shared')
    for (const file of [script, python]) {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, '')
    }
    mkdirSync(join(shared, 'models'), { recursive: true })
    assert.equal(normalizePickedRoot(fixture), root)
    assert.equal(normalizePickedRoot(dirname(script)), root)
    saveInstallation(fixture, root)
    assert.equal(configuredInstallation(fixture).path, root)
    assert.equal(resourceRoot(root), shared)
    const launch = resolveInstalledLaunch(root)
    assert.ok(launch.ok)
    assert.equal(launch.target.command, python)
    assert.ok(launch.target.args.includes(shared))
    saveInstallation(fixture, null)
    assert.equal(configuredInstallation(fixture).configured, null)
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})
