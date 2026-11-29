import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as module from '../../shared/theme'
import { createThemeController } from '../../shared/theme-controller'

type State = { theme: string; persistence: string; error: string | null; shortcutAvailable: boolean | null }
type Controller = { bootstrap: () => Promise<void>; set: (theme: string) => void; toggle: () => void }
const tick = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve() }
function fixture(getTheme: () => Promise<unknown>, setTheme: (theme: string) => Promise<unknown>) {
  assert.equal(typeof createThemeController, 'function', 'DB-backed theme controller must exist')
  let state: State
  const controller = createThemeController({
    initialTheme: 'mygo',
    api: {
      getTheme: getTheme as never,
      setTheme: setTheme as never,
      getThemeShortcutStatus: async () => ({ available: true }),
      onThemeToggle: () => () => {}
    },
    apply: () => {},
    changed: (next: State) => { state = { ...next } }
  }) as unknown as Controller
  return { controller, state: () => state! }
}
test('late bootstrap does not overwrite a newer user selection', async () => {
  let restore!: (value: unknown) => void
  const f = fixture(() => new Promise((resolve) => { restore = resolve }), async (theme) => ({ ok: true, theme }))
  const boot = f.controller.bootstrap()
  f.controller.set('mujica')
  restore({ ok: true, theme: 'mygo' })
  await boot; await tick()
  assert.equal(f.state().theme, 'mujica')
})
test('rapid selections persist in order and retain the latest choice', async () => {
  const writes: string[] = []; const finish: Array<() => void> = []
  const f = fixture(async () => ({ ok: true, theme: 'mygo' }), (theme) => {
    writes.push(theme); return new Promise((resolve) => finish.push(() => resolve({ ok: true, theme })))
  })
  f.controller.set('mujica'); f.controller.set('mygo'); f.controller.set('mujica')
  await tick(); assert.deepEqual(writes, ['mujica'])
  finish.shift()!(); await tick(); assert.deepEqual(writes, ['mujica', 'mygo'])
  finish.shift()!(); await tick(); assert.deepEqual(writes, ['mujica', 'mygo', 'mujica'])
  finish.shift()!(); await tick()
  assert.equal(f.state().theme, 'mujica'); assert.equal(f.state().persistence, 'saved')
})
test('failed persistence stays visibly unsaved and next selection can recover', async () => {
  let fail = true
  const f = fixture(async () => ({ ok: true, theme: 'mygo' }), async (theme) => {
    if (fail) throw new Error('disk full')
    return { ok: true, theme }
  })
  f.controller.set('mujica'); await tick()
  assert.equal(f.state().persistence, 'error'); assert.match(f.state().error!, /disk full/)
  fail = false; f.controller.set('mygo'); await tick()
  assert.equal(f.state().persistence, 'saved'); assert.equal(f.state().error, null)
})
test('runtime theme validation rejects arbitrary values', () => {
  for (const value of [null, {}, 'dark', 'MYGO', ' mygo ', 1]) assert.equal(module.isThemeName(value), false)
})
