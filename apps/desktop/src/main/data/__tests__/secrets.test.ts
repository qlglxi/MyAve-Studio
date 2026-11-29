import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { join, resolve } from 'node:path'
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { SecretStore, SecretStoreError, type EncryptionPort } from '../secrets'

// Real authenticated encryption in the Node tests; Electron/OS boundary is probed separately.
function encryptor(): EncryptionPort {
  const key = randomBytes(32)
  return {
    isEncryptionAvailable: () => true,
    encryptString(text) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), data])
    },
    decryptString(data) {
      const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
      cipher.setAuthTag(data.subarray(12, 28))
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8')
    }
  }
}
function fixture() {
  const dir = fs.mkdtempSync(resolve('out/tests/secrets-'))
  const file = join(dir, 'secrets.bin')
  const encryption = encryptor()
  const store = new SecretStore(file, encryption)
  return { dir, file, encryption, store, clean: () => fs.rmSync(dir, { recursive: true, force: true }) }
}
function fails(action: () => unknown, code: string) {
  assert.throws(action, (error: unknown) => error instanceof SecretStoreError && error.code === code)
}

test('absent configs return null/false; save, reload, replace and delete stay isolated by config ID', () => {
  const f = fixture()
  try {
    assert.equal(f.store.has('a'), false)
    assert.equal(f.store.loadInternal('a'), null)
    assert.equal(f.store.delete('a'), false)
    assert.equal(f.store.save('a', '  fake-alpha  '), undefined)
    f.store.save('__proto__', 'fake-prototype')
    f.store.save('b', 'fake-beta')
    const reloaded = new SecretStore(f.file, f.encryption)
    assert.equal(reloaded.loadInternal('a'), 'fake-alpha')
    assert.equal(reloaded.loadInternal('__proto__'), 'fake-prototype')
    reloaded.save('a', 'fake-updated')
    assert.equal(f.store.loadInternal('a'), 'fake-updated')
    assert.equal(reloaded.delete('a'), true)
    assert.equal(reloaded.delete('a'), false)
    assert.equal(reloaded.has('a'), false)
    assert.equal(reloaded.loadInternal('b'), 'fake-beta')
    assert.equal(reloaded.delete('b'), true)
    assert.equal(reloaded.delete('__proto__'), true)
    assert.equal(new SecretStore(f.file, f.encryption).has('b'), false)
  } finally { f.clean() }
})

test('disk and decoded ciphertext contain no plaintext keys or config IDs', () => {
  const f = fixture()
  try {
    const key = 'fake-secret-unusual-令牌'
    f.store.save('private-provider', key)
    const raw = fs.readFileSync(f.file)
    const payload = JSON.parse(raw.toString('utf8'))
    const ciphertext = Buffer.from(payload.ciphertext_b64, 'base64')
    for (const needle of [Buffer.from(key), Buffer.from(key, 'utf16le'), Buffer.from(Buffer.from(key).toString('base64')), Buffer.from('private-provider')]) {
      assert.equal(raw.includes(needle), false)
      assert.equal(ciphertext.includes(needle), false)
    }
  } finally { f.clean() }
})

test('unavailable encryption fails without creating or changing a file', () => {
  const f = fixture()
  try {
    const unavailable = new SecretStore(f.file, { ...f.encryption, isEncryptionAvailable: () => false })
    fails(() => unavailable.save('a', 'fake-secret'), 'ENCRYPTION_UNAVAILABLE')
    assert.equal(fs.existsSync(f.file), false)
    f.store.save('a', 'fake-old')
    const before = fs.readFileSync(f.file)
    for (const action of [() => unavailable.has('a'), () => unavailable.loadInternal('a'), () => unavailable.save('a', 'fake-new'), () => unavailable.delete('a')]) {
      fails(action, 'ENCRYPTION_UNAVAILABLE')
      assert.deepEqual(fs.readFileSync(f.file), before)
    }
  } finally { f.clean() }
})

test('another user or damaged ciphertext gives recovery guidance and cannot overwrite/delete existing data', () => {
  const f = fixture()
  try {
    f.store.save('a', 'fake-old')
    const before = fs.readFileSync(f.file)
    const otherUser = new SecretStore(f.file, encryptor())
    for (const action of [() => otherUser.has('a'), () => otherUser.loadInternal('a'), () => otherUser.save('a', 'fake-new'), () => otherUser.delete('a')]) {
      fails(action, 'DECRYPTION_FAILED')
      assert.throws(action, /Windows user.*backup/i)
      assert.deepEqual(fs.readFileSync(f.file), before)
    }
  } finally { f.clean() }
})

test('legacy Python and malformed or unsupported envelopes remain byte-for-byte untouched', () => {
  const f = fixture()
  try {
    const bodies = [
      { text: '{"version":1,"scheme":"dpapi","entropy":"MyAveStudio.secrets.v1","ciphertext_b64":"AAAA"}', code: 'LEGACY_FORMAT' },
      { text: 'not json', code: 'INVALID_FORMAT' },
      { text: 'null', code: 'INVALID_FORMAT' },
      { text: '{"format":"myave.electron.safeStorage","version":2,"ciphertext_b64":"AAAA"}', code: 'INVALID_FORMAT' },
      { text: '{"format":"myave.electron.safeStorage","version":1,"ciphertext_b64":"%%%"}', code: 'INVALID_FORMAT' }
    ]
    for (const { text, code } of bodies) {
      fs.writeFileSync(f.file, text)
      for (const action of [() => f.store.has('a'), () => f.store.loadInternal('a'), () => f.store.save('a', 'fake-new'), () => f.store.delete('a')]) {
        fails(action, code)
        assert.equal(fs.readFileSync(f.file, 'utf8'), text)
      }
    }
  } finally { f.clean() }
})

test('invalid decrypted payload cannot be replaced or deleted', () => {
  const f = fixture()
  try {
    for (const plaintext of ['null', '{"version":1,"entries":{"a":5}}', '{"version":1,"entries":{"a":""}}']) {
      fs.writeFileSync(f.file, JSON.stringify({ format: 'myave.electron.safeStorage', version: 1, ciphertext_b64: f.encryption.encryptString(plaintext).toString('base64') }))
      const before = fs.readFileSync(f.file)
      fails(() => f.store.save('a', 'fake-new'), 'INVALID_FORMAT')
      fails(() => f.store.delete('a'), 'INVALID_FORMAT')
      assert.deepEqual(fs.readFileSync(f.file), before)
    }
  } finally { f.clean() }
})

test('failed atomic temp write or rename preserves old keys and cleans temporary files for save and delete', () => {
  const f = fixture()
  try {
    f.store.save('a', 'fake-old')
    const before = fs.readFileSync(f.file)
    for (const phase of ['writeFileSync', 'renameSync'] as const) {
      const failingFs = { ...fs, [phase]: () => { throw new Error('fake-secret-without-known-prefix C:\\Users\\PrivateName') } }
      const store = new SecretStore(f.file, f.encryption, failingFs)
      for (const action of [() => store.save('a', 'fake-new'), () => store.delete('a')]) {
        fails(action, 'WRITE_FAILED')
        assert.deepEqual(fs.readFileSync(f.file), before)
        assert.deepEqual(fs.readdirSync(f.dir), ['secrets.bin'])
        assert.equal(f.store.loadInternal('a'), 'fake-old')
      }
    }
  } finally { f.clean() }
})

test('dependency errors never expose arbitrary secrets, usernames, paths or original causes', () => {
  const f = fixture()
  try {
    const sensitive = 'nonstandard-secret C:\\Users\\PrivateName'
    const throwing = { ...f.encryption, encryptString: () => { throw new Error(sensitive) } }
    assert.throws(() => new SecretStore(f.file, throwing).save('a', sensitive), (e: unknown) => {
      assert.ok(e instanceof SecretStoreError)
      assert.equal(e.code, 'ENCRYPTION_FAILED')
      assert.equal(`${e.message} ${e.stack}`.includes(sensitive), false)
      assert.equal('cause' in e, false)
      return true
    })
    const throwingFs = { ...fs, readFileSync: () => { throw new Error(sensitive) } }
    fails(() => new SecretStore(f.file, f.encryption, throwingFs).has('a'), 'READ_FAILED')
    const availability = { ...f.encryption, isEncryptionAvailable: () => { throw new Error(sensitive) } }
    fails(() => new SecretStore(f.file, availability).save('a', sensitive), 'ENCRYPTION_UNAVAILABLE')
  } finally { f.clean() }
})

test('blank config IDs, blank keys and relative shell paths fail before changing disk', () => {
  const f = fixture()
  try {
    fails(() => new SecretStore('relative.bin', f.encryption), 'INVALID_INPUT')
    for (const id of ['', '  ']) {
      fails(() => f.store.save(id, 'fake'), 'INVALID_INPUT')
      fails(() => f.store.has(id), 'INVALID_INPUT')
      fails(() => f.store.loadInternal(id), 'INVALID_INPUT')
      fails(() => f.store.delete(id), 'INVALID_INPUT')
    }
    fails(() => f.store.save('a', '  '), 'INVALID_INPUT')
    assert.equal(fs.existsSync(f.file), false)
  } finally { f.clean() }
})
