import * as fs from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import { randomUUID } from 'node:crypto'

/** Supplied by the main shell; this data module never imports Electron. */
export interface EncryptionPort {
  isEncryptionAvailable(): boolean
  encryptString(plaintext: string): Buffer
  decryptString(ciphertext: Buffer): string
}

type ErrorCode = 'INVALID_INPUT' | 'ENCRYPTION_UNAVAILABLE' | 'ENCRYPTION_FAILED' |
  'DECRYPTION_FAILED' | 'LEGACY_FORMAT' | 'INVALID_FORMAT' | 'READ_FAILED' | 'WRITE_FAILED'
const messages: Record<ErrorCode, string> = {
  INVALID_INPUT: 'Provide an absolute secret file path, a nonblank config ID and a nonblank key.',
  ENCRYPTION_UNAVAILABLE: 'Windows secret encryption is unavailable. Retry after Electron is ready under the intended Windows user.',
  ENCRYPTION_FAILED: 'Secret encryption failed. Retry under the intended Windows user; existing data was preserved.',
  DECRYPTION_FAILED: 'Cannot decrypt the secret file. Use the original Windows user and machine, or backup the file before explicitly resetting and re-entering keys. Existing data was preserved.',
  LEGACY_FORMAT: 'This is a Python DPAPI secret file, incompatible with Electron safeStorage. Backup it and use a separate Electron secret file; migration requires explicitly re-entering keys.',
  INVALID_FORMAT: 'The secret file format is invalid or unsupported. Restore a backup, or backup the file before explicitly resetting and re-entering keys. Existing data was preserved.',
  READ_FAILED: 'Cannot read the secret file. Check storage access and retry; existing data was preserved.',
  WRITE_FAILED: 'Cannot replace the secret file. Check storage access and free space, then retry; existing data was preserved.'
}
/** Only fixed messages/codes: no input, dependency message, path or original cause. */
export class SecretStoreError extends Error {
  constructor(public readonly code: ErrorCode) {
    super(messages[code])
    this.name = 'SecretStoreError'
  }
}

type FilePort = Pick<typeof fs, 'readFileSync' | 'mkdirSync' | 'writeFileSync' | 'renameSync' | 'unlinkSync'>
type Entries = Record<string, string>
const FORMAT = 'myave.electron.safeStorage'
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function validId(id: unknown): id is string { return typeof id === 'string' && id.trim().length > 0 }
function invalid(): never { throw new SecretStoreError('INVALID_FORMAT') }

/**
 * Main-only store. The shell supplies a dedicated absolute file path and encryption port.
 * Only the main gateway may call loadInternal; never expose plaintext through IPC/preload.
 * Synchronous read-modify-replace avoids overlapping writes in one main process. Use one
 * application instance per file; concurrent external writers are not supported.
 * Python's entropy-bound DPAPI envelope is intentionally NOT compatible with this format.
 */
export class SecretStore {
  constructor(
    private readonly file: string,
    private readonly encryption: EncryptionPort,
    private readonly filesystem: FilePort = fs
  ) {
    if (typeof file !== 'string' || !isAbsolute(file)) throw new SecretStoreError('INVALID_INPUT')
  }

  save(configId: string, key: string): void {
    this.checkId(configId)
    if (typeof key !== 'string' || !key.trim()) throw new SecretStoreError('INVALID_INPUT')
    this.available()
    const entries = this.read()
    entries[configId] = key.trim()
    this.replace(entries)
  }

  /** INTERNAL gateway credential access only. No logging, database or renderer use. */
  loadInternal(configId: string): string | null {
    this.checkId(configId)
    const entries = this.read()
    return Object.hasOwn(entries, configId) ? entries[configId] : null
  }

  /** False only for absent config/file. Recovery errors intentionally surface to the caller. */
  has(configId: string): boolean { return this.loadInternal(configId) !== null }

  /** Atomic encrypted replacement, including the last deletion (encrypted empty map). */
  delete(configId: string): boolean {
    this.checkId(configId)
    const entries = this.read()
    if (!Object.hasOwn(entries, configId)) return false
    delete entries[configId]
    this.replace(entries)
    return true
  }

  private checkId(configId: string): void {
    if (!validId(configId)) throw new SecretStoreError('INVALID_INPUT')
  }

  private available(): void {
    let available = false
    try { available = this.encryption.isEncryptionAvailable() } catch { /* fixed error below */ }
    if (!available) throw new SecretStoreError('ENCRYPTION_UNAVAILABLE')
  }

  private read(): Entries {
    let raw: string
    try { raw = this.filesystem.readFileSync(this.file, 'utf8') } catch (error) {
      if (object(error) && error.code === 'ENOENT') return Object.create(null) as Entries
      throw new SecretStoreError('READ_FAILED')
    }
    let envelope: unknown
    try { envelope = JSON.parse(raw) } catch { invalid() }
    if (!object(envelope)) invalid()
    if (envelope.scheme === 'dpapi' || envelope.entropy === 'MyAveStudio.secrets.v1') {
      throw new SecretStoreError('LEGACY_FORMAT')
    }
    if (envelope.format !== FORMAT || envelope.version !== 1 ||
        Object.keys(envelope).length !== 3 || typeof envelope.ciphertext_b64 !== 'string') invalid()
    const b64 = envelope.ciphertext_b64
    if (!b64 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(b64)) invalid()
    const ciphertext = Buffer.from(b64, 'base64')
    this.available()
    let plaintext: string
    try { plaintext = this.encryption.decryptString(ciphertext) } catch {
      throw new SecretStoreError('DECRYPTION_FAILED')
    }
    let payload: unknown
    try { payload = JSON.parse(plaintext) } catch { invalid() }
    if (!object(payload) || payload.version !== 1 || Object.keys(payload).length !== 2 || !object(payload.entries)) invalid()
    const entries: Entries = Object.create(null) as Entries
    for (const [id, key] of Object.entries(payload.entries)) {
      if (!validId(id) || typeof key !== 'string' || !key.trim()) invalid()
      entries[id] = key
    }
    return entries
  }

  private replace(entries: Entries): void {
    this.available()
    let ciphertext: Buffer
    try {
      ciphertext = this.encryption.encryptString(JSON.stringify({ version: 1, entries }))
      if (!Buffer.isBuffer(ciphertext) || ciphertext.length === 0) throw new Error()
    } catch { throw new SecretStoreError('ENCRYPTION_FAILED') }
    const body = JSON.stringify({ format: FORMAT, version: 1, ciphertext_b64: ciphertext.toString('base64') })
    // Same directory for rename; unique wx temp never clobbers a previous interrupted write.
    const temp = `${this.file}.${randomUUID()}.tmp`
    let ownedTemp = false
    try {
      this.filesystem.mkdirSync(dirname(this.file), { recursive: true })
      // Only remove our own temp on failure; wx collision must never remove somebody else's file.
      ownedTemp = true
      this.filesystem.writeFileSync(temp, body, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      this.filesystem.renameSync(temp, this.file)
      ownedTemp = false
    } catch (error) {
      if (object(error) && error.code === 'EEXIST') ownedTemp = false
      throw new SecretStoreError('WRITE_FAILED')
    } finally {
      if (ownedTemp) {
        try { this.filesystem.unlinkSync(temp) } catch { /* encrypted temp only; preserve primary error */ }
      }
    }
  }
}
