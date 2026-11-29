/**
 * 背景音乐运行时（P2-T07）· 主进程侧的唯一实现
 *
 * 职责（全部在主进程做，渲染层一行文件操作都碰不到）：
 *   1. `listState()`  两套内置音乐位 + 导入的曲子 + 当前选择 + 播放器偏好，整理成界面能直接渲染的状态；
 *   2. `select()`     选一首（值过白名单 → 写 settings → 回报新状态）；
 *   3. `importFrom()` 导入一个**主进程自己挑出来的**文件：体积 / 扩展名 / 魔术字节三重校验，
 *                     通过后按内容哈希落进 `<userData>/audio/`；
 *   4. `remove()`     显式删除一张导入的曲子（内置位删不掉；正在用的被删后回落到内置默认）；
 *   5. `setPrefs()`   音量 / 静音 / 循环，逐项校验后写库。
 *
 * 与背景图（backgrounds/runtime.ts）是同一套骨架，差异只有三处，都是任务书要求的：
 *   · 内置位有三个候选扩展名（theme-mygo.mp3 / .wav / .flac，按顺序取第一个能用的）；
 *   · 槽位里报的是**容器格式**而不是像素宽高；
 *   · 多一份播放器偏好。
 *
 * 四条硬边界（和背景图一样）：
 *   - 渲染层只能给"标识"，给不了路径与文件名；
 *   - **永不覆盖**：落盘名是内容哈希，用户原文件一个字节都不动；
 *   - 校验不过就**如实报错**（带上为什么），不悄悄换一首、不写一条"看起来成功"的记录；
 *   - 库里存了坏值 / 文件被删了 → 回落内置默认，并在 `notice` 里说清楚，
 *     而不是让界面去挂一个取不到的地址（那在 <audio> 上就是"点了没反应"）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import {
  AUDIO_PROTOCOL,
  AUDIO_PROTOCOL_HOST,
  BUILTIN_AUDIO_KEYS,
  BUILTIN_AUDIO_LABELS,
  DEFAULT_BUILTIN_AUDIO_KEY,
  MAX_AUDIO_BYTES,
  NO_AUDIO,
  builtinAudioFileNames,
  builtinAudioRef,
  customAudioRef,
  parseAudioRef,
  type AudioFormat,
  type AudioSlot,
  type AudioState,
  type BuiltinAudioKey
} from '../../shared/audio'
import { readAudioPrefs, readAudioSetting, writeAudioFlag, writeAudioSetting, writeAudioVolume } from '@main/data'
import { formatBytes } from '../backgrounds/runtime'
import { contentTypeOfFile, parseMediaProtocolUrl, storedFileName, type MediaRequestHandler } from '../media/store'
import { extensionOfAudio, inspectAudioBytes, isStoredAudioFile, resolveAudioFile } from './audio-file'

/** 协议处理器（形状与背景图一致）。 */
export type AudioRequestHandler = MediaRequestHandler

/** 一首已落盘的导入曲子在目录里的样子。 */
export interface StoredAudioFile {
  /** 目录内文件名（`<sha256>.<ext>`），不对外暴露绝对路径 */
  fileName: string
  /** 标识（`custom:<文件名>`） */
  ref: string
  /** 原始文件名（只在内存里流转，**不进 settings**） */
  label: string
  /** 容器格式 */
  format: AudioFormat
  /** 文件体积（字节） */
  bytes: number
  /** 落盘时间（ISO） */
  importedAt: string
}

/** 运行时的构造参数。**全部可注入**，于是探针能用临时目录把每条分支跑一遍。 */
export interface CreateAudioRuntimeOptions {
  /** 库句柄（选择与偏好都存 settings 表） */
  db: Database
  /** 自定义协议的注册函数（默认走 electron 的 protocol.handle），抽出来是为了本文件不 import electron */
  registerProtocol: (scheme: string, handler: AudioRequestHandler) => void
  /** **内置**音乐目录（`theme-mygo.*` / `theme-mujica.*`；曲子由主人选，P6-T04） */
  builtinDirectory: string
  /** **导入**音乐目录（`<userData>/audio`），可注入便于自检 */
  storageDirectory: string
}

/** 音乐运行时对外能力。 */
export interface AudioRuntime {
  /** 界面要的全部状态（清单 + 当前选择 + 偏好 + 要给主人看的解释） */
  listState: () => AudioState
  /** 选一首（`none` / `builtin:*` / `custom:*`）；值不合法或曲子不在 → 抛错 */
  select: (ref: unknown) => AudioState
  /** 导入音频文件。**调用方必须传"主进程自己挑出来的绝对路径"** */
  importFrom: (sourceFile: string, originalName?: string) => AudioState
  /** 显式删除一首导入的曲子。返回删除后（可能已回落）的状态。 */
  remove: (ref: unknown) => AudioState
  /** 改播放器偏好（音量 / 静音 / 循环），只改传进来的那几项 */
  setPrefs: (patch: { volume?: unknown; muted?: unknown; loop?: unknown }) => AudioState
  /** 把协议处理器挂上（主进程 ready 后调一次） */
  register: () => void
}

export function createAudioRuntime(options: CreateAudioRuntimeOptions): AudioRuntime {
  const { db, registerProtocol, builtinDirectory, storageDirectory } = options

  /**
   * 本次进程内"导入时的原始文件名"备忘（文件名 → 主人原来那个名字）。
   * 刻意**不落盘**：原始文件名属于主人的隐私（可能带"歌名/专辑/人名"），
   * 存进 settings 或目录里等于把敏感元数据长留；渲染层只需要当次会话看得到。
   */
  const labelOverrides = new Map<string, string>()

  /** 导入曲目的索引（磁盘目录是真相源，这份是"每次列目录重建"的投影）。 */
  function readStoredFiles(): StoredAudioFile[] {
    if (!existsSync(storageDirectory)) return []
    const found: StoredAudioFile[] = []
    for (const entry of readdirSync(storageDirectory)) {
      if (!isStoredAudioFile(entry)) continue
      const full = join(storageDirectory, entry)
      let stat
      try {
        stat = statSync(full)
      } catch {
        continue
      }
      if (!stat.isFile()) continue
      let header: { format: AudioFormat } | null = null
      try {
        header = inspectAudioBytes(readFileSync(full))
      } catch {
        header = null
      }
      // 目录里出现了"不符合内容寻址命名规范"或"根本不是音频"的文件：不列、不认
      if (!header) continue
      found.push({
        fileName: entry,
        ref: customAudioRef(entry),
        label: labelOverrides.get(entry) ?? `导入的曲子（${entry.slice(0, 8)}）`,
        format: header.format,
        bytes: stat.size,
        importedAt: stat.mtime.toISOString()
      })
    }
    found.sort((a, b) => (a.importedAt < b.importedAt ? 1 : a.importedAt > b.importedAt ? -1 : 0))
    return found
  }

  /**
   * 一个内置音乐位：三个候选扩展名按顺序试，**第一个真能用的**算数。
   * 于是主人把曲子命名成 theme-mygo.mp3 或 .flac 都能被认出来，不用改代码。
   */
  function builtinSlot(key: BuiltinAudioKey): AudioSlot {
    for (const name of builtinAudioFileNames(key)) {
      const file = resolveAudioFile(builtinDirectory, name)
      if (!file || !existsSync(file)) continue
      let header: { format: AudioFormat } | null = null
      try {
        header = inspectAudioBytes(readFileSync(file))
      } catch {
        header = null
      }
      if (!header) continue
      return {
        ref: builtinAudioRef(key),
        kind: 'builtin',
        label: BUILTIN_AUDIO_LABELS[key],
        available: true,
        url: audioUrl(builtinAudioRef(key)),
        format: header.format,
        bytes: statSync(file).size,
        importedAt: null
      }
    }
    // 三个扩展名都没有（或都是坏文件）：如实报"取不到"，界面写清楚"曲子还没到位"
    return {
      ref: builtinAudioRef(key),
      kind: 'builtin',
      label: BUILTIN_AUDIO_LABELS[key],
      available: false,
      url: null,
      format: null,
      bytes: null,
      importedAt: null
    }
  }

  function customSlot(file: StoredAudioFile): AudioSlot {
    return {
      ref: file.ref,
      kind: 'custom',
      label: file.label,
      available: true,
      url: audioUrl(file.ref),
      format: file.format,
      bytes: file.bytes,
      importedAt: file.importedAt
    }
  }

  /** 标识 → 协议地址（渲染层只拿到这个，拿不到路径）。 */
  function audioUrl(ref: string): string {
    return `${AUDIO_PROTOCOL}://${AUDIO_PROTOCOL_HOST}/${encodeURIComponent(ref)}`
  }

  /** 标识 → 磁盘上的绝对路径。返回 null = 这个标识当前没有可用的文件。 */
  function locate(ref: string): string | null {
    const parsed = parseAudioRef(ref)
    if (!parsed) return null
    if (parsed.kind === 'none') return null
    if (parsed.kind === 'builtin') {
      for (const name of builtinAudioFileNames(parsed.key)) {
        const file = resolveAudioFile(builtinDirectory, name)
        if (file && existsSync(file)) return file
      }
      return null
    }
    return resolveAudioFile(storageDirectory, parsed.fileName)
  }

  /** 文件是不是真在而且**真的是音频**（解得出容器格式）；解不出就当作"没有这首"。 */
  function usable(path: string | null): boolean {
    if (!path || !existsSync(path)) return false
    try {
      if (!statSync(path).isFile()) return false
      return inspectAudioBytes(readFileSync(path)) !== null
    } catch {
      return false
    }
  }

  /**
   * 当前状态。三件事一起算（顺序很重要）：
   *   1. 清单：两套内置位恒在最前（缺曲时 available=false，界面写"曲子还没到位"），然后是导入的；
   *   2. 生效值：库里存的能用就用库里的；不能用（没存过 / 存了坏值 / 文件被删）→ 回落内置默认；
   *   3. notice：只有"真的发生了回落且主人需要知道"时才给一句话，别的场合一律 null。
   */
  function listState(): AudioState {
    const stored = readAudioSetting(db)
    const slots: AudioSlot[] = [
      ...BUILTIN_AUDIO_KEYS.map((key) => builtinSlot(key)),
      ...readStoredFiles().map((file) => customSlot(file))
    ]
    const prefs = readAudioPrefs(db)

    const available = new Set(slots.filter((slot) => slot.available).map((slot) => slot.ref))
    const storedParsed = parseAudioRef(stored)

    // `none` 必须**单独**放行（"不用音乐"本来就不对应任何一首曲子，永远不在 available 里）。
    // 背景图那边就因为漏了这一条，把"主人点了不用背景图"误判成"图丢了"——
    // 同款 bug 在这里提前避免（见 backgrounds/runtime.ts 里 2026-10-13 的注释）。
    if (storedParsed && (storedParsed.kind === 'none' || available.has(storedParsed.ref))) {
      return { stored, effective: storedParsed.ref, slots, prefs, notice: null }
    }
    if (stored === null) {
      return { stored: null, effective: NO_AUDIO, slots, prefs, notice: null }
    }

    const fallback = builtinAudioRef(DEFAULT_BUILTIN_AUDIO_KEY)
    return {
      stored,
      // 库里是坏值 → 当"没选音乐"；值是好的但文件不在了 → 回落内置默认位
      effective: storedParsed ? fallback : NO_AUDIO,
      slots,
      prefs,
      notice: storedParsed
        ? `上次选的那首（${describeRef(storedParsed.ref, slots)}）现在找不到文件了，已先回到默认音乐位。`
        : `数据库里存的音乐选择看不懂（${JSON.stringify(stored)}），已先按"不用音乐"处理，重新选一次就会覆盖掉。`
    }
  }

  /** 给主人看的一句人话描述。 */
  function describeRef(ref: string, slots: AudioSlot[]): string {
    return slots.find((slot) => slot.ref === ref)?.label ?? ref
  }

  function select(ref: unknown): AudioState {
    const parsed = parseAudioRef(ref)
    if (!parsed) {
      throw new Error('音乐标识不认识（只能是 none / builtin:mygo / builtin:mujica / custom:<文件名>）')
    }
    if (parsed.kind !== 'none' && !usable(locate(parsed.ref))) {
      throw new Error('这首曲子现在取不到（文件不在或不是有效音频），换一首再试')
    }
    writeAudioSetting(db, parsed.ref)
    return listState()
  }

  /**
   * 导入。三重校验，缺一不可：
   *   1. 体积：超过上限直接拒（一首无损曲几十 MB，上限 50MB）；
   *   2. 扩展名：必须 mp3 / wav / flac；
   *   3. **魔术字节 + 结构**：光有扩展名不算数（把 myave.db 改名成 .mp3 必须被挡下）。
   * 通过后按内容哈希写进 storageDirectory：**同名 = 同内容，所以永远不覆盖主人的文件**。
   */
  function importFrom(sourceFile: string, originalName?: string): AudioState {
    if (typeof sourceFile !== 'string' || sourceFile.trim() === '') {
      throw new Error('没有拿到要导入的文件')
    }
    let stat
    try {
      stat = statSync(sourceFile)
    } catch {
      throw new Error('读不到这个文件（可能已被移动或删掉）')
    }
    if (!stat.isFile()) throw new Error('选中的不是一个文件')
    if (stat.size <= 0) throw new Error('这个文件是空的，不是音频')
    if (stat.size > MAX_AUDIO_BYTES) {
      throw new Error(`音频太大了（${formatBytes(stat.size)}），上限是 ${formatBytes(MAX_AUDIO_BYTES)}`)
    }

    const displayName = originalName ?? sourceFile.split(/[\\/]/).pop() ?? '导入的曲子'
    const extension = extensionOfAudio(displayName)
    if (extension === null) {
      throw new Error('只支持 mp3 / wav / flac 三种音频，这个文件的后缀不是这三种')
    }

    const bytes = readFileSync(sourceFile)
    const header = inspectAudioBytes(bytes)
    if (!header) {
      throw new Error('这个文件的内容不是有效的 mp3 / wav / flac（只看后缀不够，内容也要对得上）')
    }

    mkdirSync(storageDirectory, { recursive: true })
    // 落盘名 = 内容哈希（规则在 media/store.ts，与背景图共用一份，不另写第二套命名）
    const storedName = storedFileName(bytes, header.extension)
    const target = resolveAudioFile(storageDirectory, storedName)
    if (!target) throw new Error('落盘文件名没通过校验，已中止导入') // 理论上不可达，宁可报错也别乱写

    if (!existsSync(target)) writeFileSync(target, bytes, { flag: 'wx' })
    labelOverrides.set(storedName, displayName)

    // 导入完**自动选中**：主人点了"导入"显然是想听它
    writeAudioSetting(db, customAudioRef(storedName))
    return listState()
  }

  /** 删除一首导入的曲子。内置音乐位删不掉（那是随包资源）。 */
  function remove(ref: unknown): AudioState {
    const parsed = parseAudioRef(ref)
    if (!parsed || parsed.kind === 'none') {
      throw new Error('要删的是哪一首？标识不认识')
    }
    if (parsed.kind === 'builtin') {
      throw new Error('两套内置音乐位不能删（可以换成听别的曲子，但位子要留着）')
    }
    const path = resolveAudioFile(storageDirectory, parsed.fileName)
    if (!path) throw new Error('这个文件名没通过校验，已中止删除')
    if (!existsSync(path)) throw new Error('这首曲子已经不在了（可能刚被删过）')

    unlinkSync(path)
    labelOverrides.delete(parsed.fileName)

    // 删掉的正好是正在用的那首 → 选择也得跟着落地，不能留一个指向空气的库值
    if (readAudioSetting(db) === parsed.ref) {
      writeAudioSetting(db, builtinAudioRef(DEFAULT_BUILTIN_AUDIO_KEY))
    }
    return listState()
  }

  /**
   * 改播放器偏好。只处理传进来的项，逐项校验（音量必须是 0~1 的数字、开关必须是布尔），
   * 任何一项不合法就抛错**且一项都不写** —— 免得出现"音量写了、静音没写"的半套状态。
   */
  function setPrefs(patch: { volume?: unknown; muted?: unknown; loop?: unknown }): AudioState {
    if (!patch || typeof patch !== 'object') throw new Error('偏好参数不对')
    const hasVolume = Object.prototype.hasOwnProperty.call(patch, 'volume')
    const hasMuted = Object.prototype.hasOwnProperty.call(patch, 'muted')
    const hasLoop = Object.prototype.hasOwnProperty.call(patch, 'loop')
    if (!hasVolume && !hasMuted && !hasLoop) throw new Error('没说要改哪一项偏好')

    // 先全部校验，再统一落库（校验失败时一项都不写）
    const volume = hasVolume ? patch.volume : undefined
    const muted = hasMuted ? patch.muted : undefined
    const loop = hasLoop ? patch.loop : undefined
    if (hasVolume && (typeof volume !== 'number' || !Number.isFinite(volume))) throw new Error('音量必须是 0~1 的数字')
    if (hasMuted && typeof muted !== 'boolean') throw new Error('静音开关只能是 true / false')
    if (hasLoop && typeof loop !== 'boolean') throw new Error('循环开关只能是 true / false')

    if (hasVolume) writeAudioVolume(db, volume)
    if (hasMuted) writeAudioFlag(db, 'muted', muted)
    if (hasLoop) writeAudioFlag(db, 'loop', loop)
    return listState()
  }

  /**
   * 注册自定义协议：`myave-audio://track/<标识>`。
   * 这里是渲染层唯一能取到音频字节的入口，所以它必须自己把关：
   *   - 地址形状只认 `myave-audio://track/<一个路径段>`，别的一律 null（→404）；
   *   - 标识交给 resolveAudioFile 白名单解析 → **永远只可能在
   *     assets/audio 或 <userData>/audio 两个目录里**取文件；
   *   - 目录外的东西（`myave-audio://track/..%2F..%2Fdb%2Fmyave.db`）一律拒绝，返回 404。
   */
  function handleProtocolRequest(requestUrl: string): { body: Buffer; contentType: string } | null {
    const ref = parseAudioProtocolUrl(requestUrl)
    if (ref === null) return null
    const path = locate(ref)
    if (!path || !usable(path)) return null
    try {
      return { body: readFileSync(path), contentType: contentTypeOfFile(path) }
    } catch {
      return null
    }
  }

  return {
    listState,
    select,
    importFrom,
    remove,
    setPrefs,
    register: () => registerProtocol(AUDIO_PROTOCOL, handleProtocolRequest)
  }
}

/**
 * 解析协议地址，只接受 `myave-audio://track/<标识>` 这一种形状。
 * 形状规则与背景图共用（media/store.ts 的 parseMediaProtocolUrl），这里只补上"标识得是合法音频标识"。
 */
export function parseAudioProtocolUrl(requestUrl: string): string | null {
  return parseMediaProtocolUrl(requestUrl, {
    scheme: AUDIO_PROTOCOL,
    host: AUDIO_PROTOCOL_HOST,
    isAllowedRef: (ref) => parseAudioRef(ref) !== null
  })
}
