import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { resolveLaunchTarget } from '@shared/workbench-runner'
import { detectComfyUiInstallation } from './detect'

const preferenceFile = 'comfy-installation.json'
const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() === true

export function resourceRoot(root: string | null, exists: (path: string) => boolean = existsSync): string | null {
  if (!root) return null
  if (!exists(join(root, 'ComfyUI', 'main.py'))) return root
  const shared = join(dirname(dirname(root)), 'ComfyUI-Shared')
  if (basename(dirname(root)).toLowerCase() === 'comfyui-installs' && exists(join(shared, 'models'))) return shared
  return join(root, 'ComfyUI')
}

export function resolveInstalledLaunch(root: string | null, exists: (path: string) => boolean = existsSync) {
  if (root) {
    const script = join(root, 'ComfyUI', 'main.py')
    const python = join(root, 'standalone-env', 'python.exe')
    if (exists(script) && exists(python)) {
      const base = resourceRoot(root, exists)!
      return { ok: true as const, target: { name: 'ComfyUI (standalone)', command: python,
        args: [script, '--windows-standalone-build', '--base-directory', base, '--listen', '127.0.0.1', '--port', '8188'],
        cwd: dirname(script) } }
    }
    const embedded = join(root, 'python_embeded', 'python.exe')
    if (exists(script) && exists(embedded)) {
      return { ok: true as const, target: { name: 'ComfyUI (portable)', command: embedded,
        args: ['-s', script, '--windows-standalone-build'], cwd: root } }
    }
  }
  const resolved = resolveLaunchTarget(root, exists)
  if (resolved.ok && process.platform === 'win32' && resolved.target.name.endsWith('.bat')) {
    const { name, command } = resolved.target
    return { ok: true as const, target: {
      name, command: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/c', '.\\' + name], cwd: dirname(command)
    } }
  }
  return resolved
}

export function normalizePickedRoot(directory: string): string | null {
  const selected = resolve(directory)
  const candidates = [selected, join(selected, 'ComfyUI-Installs', 'ComfyUI')]
  if (isFile(join(selected, 'main.py'))) candidates.push(dirname(selected))
  return candidates.find(root => resolveInstalledLaunch(root, isFile).ok) ?? null
}

export function configuredInstallation(userData: string) {
  const file = join(userData, preferenceFile)
  if (!existsSync(file)) return { ...detectComfyUiInstallation(), configured: null }
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { directory?: unknown } | null
    if (typeof saved?.directory === 'string' && saved.directory.trim() !== '') {
      const valid = resolveInstalledLaunch(saved.directory, isFile).ok
      return { installed: valid, path: valid ? saved.directory : null, configured: saved.directory }
    }
  } catch {
    // 损坏的偏好文件可以在设置中心重新保存。
  }
  return { ...detectComfyUiInstallation(), configured: null }
}

export function saveInstallation(userData: string, directory: string | null): void {
  const file = join(userData, preferenceFile)
  if (directory === null) {
    rmSync(file, { force: true })
    return
  }
  writeFileSync(file + '.tmp', JSON.stringify({ directory }), 'utf8')
  renameSync(file + '.tmp', file)
}
