/**
 * 密钥存储 · Windows safeStorage（DPAPI）真机探针（P2-T10/T11 底座）
 *
 * 三件事必须真机验，不能只靠注入假加密器：
 *   1. safeStorage 在本机确实可用，且加密后的文件里搜不到明文；
 *   2. **换一个进程还能解开**（"重启后密钥还在"这件事的实质）；
 *   3. 密文被损坏 / 是 Python 那份旧格式时，拒绝覆盖、报可行动的错误。
 *
 * 为什么必须是"三个独立进程"而不是父子嵌套：
 *   Windows 上 safeStorage 的密钥材料落在 profile 的 `Local State` 里，
 *   **优雅退出时才刷盘**。所以：
 *     - 用 app.exit() 硬退 → 密钥材料没落盘 → 下一个进程必然解不开（实测踩过）；
 *     - 父进程边跑边 spawn 子进程 → 父进程还没退出 → 同样没落盘。
 *   因此本脚本用**普通 node 当驱动**，依次起三个 electron 进程（各自优雅退出）：
 *     phase=encrypt → phase=verify → phase=tamper
 *
 * 跑法（普通 node 即可，脚本自己找 electron）：
 *   cd <工作区>\apps\desktop
 *   & '<盘符>:\toolchain\node\node.exe' scripts\secrets-dpapi-probe.cjs
 *   （或 npm run probe:secrets）
 *
 * 用的是**假密钥**（fake-…），只落在 out/probes 下的临时目录里，跑完删掉；
 * 全程不打印密钥、密文、文件内容，失败信息也只有断言消息与退出码。
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawnSync } = require('node:child_process')

const DESKTOP = path.resolve(__dirname, '..')
const FAKE_KEY = 'fake-offline-secret-probe-123456'
const FAKE_SECOND = 'fake-second-key'

/** 当前是不是跑在真 electron 里（不是就说明是驱动进程） */
function inElectron() {
  try {
    const electron = require('electron')
    return typeof electron === 'object' && electron !== null && typeof electron.app === 'object'
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// 驱动：普通 node 进程，依次起三个 electron 阶段
// ---------------------------------------------------------------------------
function drive() {
  const electronPath = require('electron') // 普通 node 下这就是 electron 可执行文件路径
  if (typeof electronPath !== 'string') {
    console.error('FAIL 拿不到 electron 可执行文件路径（是不是误在 electron 里跑了驱动？）')
    process.exit(2)
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'myave-secrets-probe-'))
  const phases = ['encrypt', 'verify', 'tamper']
  try {
    for (const phase of phases) {
      // ELECTRON_RUN_AS_NODE 必须**真删掉**（设成空串不算未设置：electron 仍会退化成纯 Node，
      // 于是子进程又把驱动跑一遍 → 无限自我派生。踩过一次，这里加两道护栏）。
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      env.MYAVE_SECRETS_PROBE_CHILD = '1'

      const result = spawnSync(electronPath, [__filename, '--phase=' + phase, root], {
        stdio: 'inherit',
        env,
        timeout: 60000
      })
      if (result.status !== 0) {
        console.error(`FAIL 阶段 ${phase} 没通过（exit=${String(result.status)}）`)
        process.exit(1)
      }
    }
    console.log('SECRETS_PROBE_OK encrypt / cross-process-decrypt / tamper-rejection 三个阶段都通过')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 阶段：真 electron（safeStorage 要 app ready 才可用）
// ---------------------------------------------------------------------------
function phase() {
  const { app } = require('electron')
  const arg = process.argv.find((a) => a.startsWith('--phase='))
  const name = arg ? arg.slice('--phase='.length) : ''
  const root = process.argv[process.argv.indexOf(arg) + 1]
  if (!name || !root) {
    console.error('用法：electron <cli.js> scripts/secrets-dpapi-probe.cjs --phase=<encrypt|verify|tamper> <临时目录>')
    app.exit(2)
    return
  }

  // 固定的临时 profile：三个阶段必须共用同一个（否则等于换机器，解不开是正常的）
  const profile = path.join(root, 'profile')
  fs.mkdirSync(profile, { recursive: true })
  app.setPath('userData', profile)

  const esbuild = require('esbuild')
  const storeFile = path.join(root, 'store.cjs')

  app
    .whenReady()
    .then(() => {
      if (name === 'encrypt') {
        // 只有加密阶段需要重新打包（后面两个阶段直接复用同一份产物）
        for (const [source, out] of [
          ['src/main/data/secrets.ts', 'store.cjs'],
          ['src/main/security/encryption.ts', 'encryption.cjs']
        ]) {
          esbuild.buildSync({
            entryPoints: [path.join(DESKTOP, source)],
            outfile: path.join(root, out),
            bundle: true,
            platform: 'node',
            format: 'cjs',
            external: ['electron'],
            logLevel: 'silent'
          })
        }
      }

      const { SecretStore, SecretStoreError } = require(storeFile)
      const { electronEncryption } = require(path.join(root, 'encryption.cjs'))
      const file = path.join(root, 'secrets.bin')
      const store = new SecretStore(file, electronEncryption)

      const check = (ok, message) => {
        if (!ok) throw new Error(message)
      }

      if (name === 'encrypt') {
        check(electronEncryption.isEncryptionAvailable(), '本机 safeStorage 不可用')
        store.save('first', FAKE_KEY)
        store.save('second', FAKE_SECOND)
        check(store.loadInternal('first') === FAKE_KEY, '本进程内读回不一致')

        // 落盘文件里不许出现明文（含 UTF-16 与 base64 两种形态）
        const raw = fs.readFileSync(file)
        const ciphertext = Buffer.from(JSON.parse(raw.toString('utf8')).ciphertext_b64, 'base64')
        for (const needle of [
          Buffer.from(FAKE_KEY, 'utf8'),
          Buffer.from(FAKE_KEY, 'utf16le'),
          Buffer.from(Buffer.from(FAKE_KEY, 'utf8').toString('base64'))
        ]) {
          check(!raw.includes(needle) && !ciphertext.includes(needle), '文件里出现了明文密钥')
        }
        console.log('PASS 1/3 加密落盘且文件内无明文（本机 safeStorage 可用）')
      }

      if (name === 'verify') {
        // 这一步才是"重启后密钥还在"的实质：另一个进程、同一个 profile
        check(store.has('first'), '新进程读不到 first')
        check(store.loadInternal('first') === FAKE_KEY, '新进程解出的 first 不一致')
        check(store.loadInternal('second') === FAKE_SECOND, '新进程解出的 second 不一致')
        check(store.delete('first'), '删除 first 应当返回 true')
        check(!store.has('first'), '删除后 first 仍然存在')
        check(store.has('second'), '删除 first 时误伤了 second')
        console.log('PASS 2/3 新进程能解开旧密文，且删除只影响指定配置')
      }

      if (name === 'tamper') {
        const envelope = JSON.parse(fs.readFileSync(file, 'utf8'))
        const original = envelope.ciphertext_b64
        envelope.ciphertext_b64 = Buffer.alloc(Buffer.from(original, 'base64').length).toString('base64')
        fs.writeFileSync(file, JSON.stringify(envelope))
        const damaged = fs.readFileSync(file)

        // 四个动作都必须报"解不开"（而不是静默覆盖 / 当成空文件）
        for (const [label, action] of [
          ['has', () => store.has('second')],
          ['loadInternal', () => store.loadInternal('second')],
          ['save', () => store.save('second', FAKE_KEY)],
          ['delete', () => store.delete('second')]
        ]) {
          let caught = null
          try {
            action()
          } catch (err) {
            caught = err
          }
          check(
            caught instanceof SecretStoreError && caught.code === 'DECRYPTION_FAILED',
            `${label} 对损坏密文的反应不对（应当报 DECRYPTION_FAILED）`
          )
        }
        check(fs.readFileSync(file).equals(damaged), '损坏文件被改写了（应当原样保留）')

        // Python 那份 DPAPI 信封要被识别成旧格式并拒绝覆盖
        fs.writeFileSync(
          file,
          JSON.stringify({ version: 1, scheme: 'dpapi', entropy: 'MyAveStudio.secrets.v1', ciphertext_b64: original })
        )
        const legacy = fs.readFileSync(file)
        let legacyError = null
        try {
          store.save('third', FAKE_KEY)
        } catch (err) {
          legacyError = err
        }
        check(
          legacyError instanceof SecretStoreError && legacyError.code === 'LEGACY_FORMAT',
          'Python 旧格式没被识别为 LEGACY_FORMAT'
        )
        check(fs.readFileSync(file).equals(legacy), '旧格式文件被改写了（应当原样保留并提示迁移）')
        console.log('PASS 3/3 损坏密文与旧格式都被拒绝，且原文件保持不动')
      }

      // 优雅退出：让 profile 的 Local State 落盘（下一个阶段才解得开）
      app.quit()
    })
    .catch((err) => {
      console.error('FAIL ' + String(err && err.message ? err.message : err))
      app.exit(1)
    })
}

if (inElectron()) {
  phase()
} else if (process.env.MYAVE_SECRETS_PROBE_CHILD === '1') {
  // 护栏：子进程本该是真 electron。走到这里说明 ELECTRON_RUN_AS_NODE 还在，
  // 再往下就会自己派生自己。宁可报错也不许递归。
  console.error('FAIL 子进程没有以真 electron 运行（ELECTRON_RUN_AS_NODE 没清干净）')
  process.exit(2)
} else {
  drive()
}
