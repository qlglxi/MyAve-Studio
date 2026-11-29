/**
 * 背景图运行时（P2-T06）· 主进程侧的唯一实现
 *
 * 职责（全部在主进程做，渲染层一行文件操作都碰不到）：
 *   1. `listState()`  把"两套内置图位 + 主人导入的图 + 当前选择"整理成界面能直接渲染的状态；
 *   2. `select()`     选一个背景（值过白名单 → 写 settings 表 → 回报新状态）；
 *   3. `importFrom()` 导入一个**主进程自己挑出来的**文件：体积 / 扩展名 / 魔术字节三重校验，
 *                     通过后按内容哈希落进 `<userData>/backgrounds/`；
 *   4. `remove()`     **显式删除**一张导入的图（内置图位删不掉；正在用的那张被删后回落到内置默认）。
 *
 * 四条硬边界：
 *   - 渲染层给进来的东西只有"标识"（`builtin:mygo` 这种），给不了路径、给不了文件名；
 *   - **永不覆盖**：落盘名是内容哈希，同名即同内容，写进去等于没写；用户原文件一个字节都不动；
 *   - 校验不过就**如实报错**（带上为什么），不悄悄换一张、不写一条"看起来成功"的库记录；
 *   - 库里存了坏值 / 图被主人从盘上删了 → 回落到内置默认，并在 `notice` 里说清楚，
 *     而不是让界面挂一张取不到的图（那就是任务书禁止的"破图"）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import {
  BACKGROUND_PROTOCOL,
  BACKGROUND_PROTOCOL_HOST,
  DEFAULT_BUILTIN_KEY,
  NO_BACKGROUND,
  builtinFileName,
  builtinRef,
  BUILTIN_BACKGROUND_KEYS,
  BUILTIN_BACKGROUND_LABELS,
  customRef,
  parseBackgroundRef,
  type BackgroundSlot,
  type BackgroundState,
  type BuiltinBackgroundKey
} from '../../shared/backgrounds'
import { readBackgroundSetting, writeBackgroundSetting } from '@main/data'
import {
  contentTypeOfFile as sharedContentTypeOfFile,
  parseMediaProtocolUrl
} from '../media/store'
import {
  inspectImageBytes,
  isStoredBackgroundFile,
  MAX_IMAGE_BYTES,
  resolveBackgroundFile,
  storedBackgroundFileName,
  type ImageHeader
} from './image'

/** 一张已落盘的导入图在目录里的样子。 */
export interface StoredBackgroundFile {
  /** 目录内文件名（`<sha256>.<ext>`），不对外暴露绝对路径 */
  fileName: string
  /** 标识（`custom:<文件名>`） */
  ref: string
  /** 原始文件名（只在内存里流转，**不进 settings**；界面上显示给主人认） */
  label: string
  /** 原始宽高（从魔术字节解出来，不是渲染层猜的） */
  naturalWidth: number
  naturalHeight: number
  /** 文件体积（字节） */
  bytes: number
  /** 落盘时间（ISO） */
  importedAt: string
}

/** 运行时的构造参数。**全部可注入**，于是 electron 探针能用临时目录把每条分支跑一遍。 */
export interface CreateBackgroundRuntimeOptions {
  /** 库句柄（选择就存在 settings 表里） */
  db: Database
  /**
   * 自定义协议的注册函数（默认走 electron 的 protocol.handle）。
   * 单独抽出来是为了：本文件不 import electron，纯 node 也能构造一个假实现做自检。
   */
  registerProtocol: (scheme: string, handler: ProtocolRequestHandler) => void
  /** **内置**默认图目录（`bg-mygo.png` / `bg-mujica.png`；P6-T03 由主人出图） */
  builtinDirectory: string
  /** **导入**图目录（`<userData>/backgrounds`），可注入便于自检 */
  storageDirectory: string
}

/**
 * 协议请求处理器：给定请求地址，返回响应或 null（null = 主进程回 404）。
 * 形状刻意贴着 electron 的 `protocol.handle`，但本文件不 import electron。
 *
 * `contentType` 由**解析出来的真实文件**决定（不是从地址里猜的）：
 * 内置位的地址是 `myave-bg://image/builtin%3Amygo`，里面根本没有扩展名 ——
 * 早先那版按地址尾巴判类型，于是内置图被回成 application/octet-stream（2026-10-13 探针抓到）。
 */
export type ProtocolRequestHandler = (requestUrl: string) => { body: Buffer; contentType: string } | null

/** 背景图运行时对外能力。 */
export interface BackgroundRuntime {
  /** 界面要的全部状态（清单 + 当前选择 + 要给主人看的解释） */
  listState: () => BackgroundState
  /** 选一个背景图（`none` / `builtin:*` / `custom:*`）；值不合法或图不在 → 抛错 */
  select: (ref: unknown) => BackgroundState
  /**
   * 导入图片文件。**调用方必须传"主进程自己挑出来的绝对路径"**（渲染层到不了这里），
   * 由 IPC 层从主进程的打开对话框拿。
   */
  importFrom: (sourceFile: string, originalName?: string) => BackgroundState
  /** 显式删除一张导入的图。返回删除后（可能已回落）的状态。 */
  remove: (ref: unknown) => BackgroundState
  /** 把协议处理器挂上（主进程 ready 后调一次） */
  register: () => void
}

export function createBackgroundRuntime(options: CreateBackgroundRuntimeOptions): BackgroundRuntime {
  const { db, registerProtocol, builtinDirectory, storageDirectory } = options

  /** 导入图的元数据索引：文件名 → 展示信息（磁盘目录是真相源，这份是"每次列目录重建"的投影） */
  function readStoredFiles(): StoredBackgroundFile[] {
    if (!existsSync(storageDirectory)) return []
    const found: StoredBackgroundFile[] = []
    for (const entry of readdirSync(storageDirectory)) {
      if (!isStoredBackgroundFile(entry)) continue
      const full = join(storageDirectory, entry)
      let stat
      try {
        stat = statSync(full)
      } catch {
        continue
      }
      if (!stat.isFile()) continue
      let header: ImageHeader | null = null
      try {
        header = inspectImageBytes(readFileSync(full))
      } catch {
        header = null
      }
      // 目录里出现了"不符合内容寻址命名规范"的文件（比如主人手工丢进去的）：不列、不认。
      // 列出来就等于把它当自己人，之后删除会动到主人的文件。
      if (!header) continue
      found.push({
        fileName: entry,
        ref: customRef(entry),
        // 文件名就是内容哈希，主人认不出哪张是哪张；这里用哈希前 8 位当"代号"，
        // 真正的人类可读名字在导入那一次随 state 回给界面（见 labelOverrides）。
        label: labelOverrides.get(entry) ?? `导入的图（${entry.slice(0, 8)}）`,
        naturalWidth: header.width,
        naturalHeight: header.height,
        bytes: stat.size,
        importedAt: stat.mtime.toISOString()
      })
    }
    found.sort((a, b) => (a.importedAt < b.importedAt ? 1 : a.importedAt > b.importedAt ? -1 : 0))
    return found
  }

  /**
   * 这次进程内"导入时的原始文件名"备忘（文件名 → 主人原来那个名字）。
   * 刻意**不落盘**：原始文件名属于主人的隐私（可能带"公司名/人名/日期"），
   * 存进 settings 或目录里等于把敏感元数据长留；渲染层只需要当次会话看得到。
   */
  const labelOverrides = new Map<string, string>()

  function builtinSlot(key: BuiltinBackgroundKey): BackgroundSlot {
    const file = resolveBackgroundFile(builtinDirectory, builtinFileName(key))
    let header: ImageHeader | null = null
    if (file && existsSync(file)) {
      try {
        header = inspectImageBytes(readFileSync(file))
      } catch {
        header = null
      }
    }
    const available = header !== null
    return {
      ref: builtinRef(key),
      kind: 'builtin',
      label: BUILTIN_BACKGROUND_LABELS[key],
      available,
      url: available ? backgroundUrl(builtinRef(key)) : null,
      naturalWidth: header?.width ?? null,
      naturalHeight: header?.height ?? null,
      importedAt: null,
      bytes: file && existsSync(file) ? statSync(file).size : null
    }
  }

  function customSlot(file: StoredBackgroundFile): BackgroundSlot {
    return {
      ref: file.ref,
      kind: 'custom',
      label: file.label,
      available: true,
      url: backgroundUrl(file.ref),
      naturalWidth: file.naturalWidth,
      naturalHeight: file.naturalHeight,
      importedAt: file.importedAt,
      bytes: file.bytes
    }
  }

  /** 标识 → 协议地址（渲染层只拿到这个，拿不到路径）。 */
  function backgroundUrl(ref: string): string {
    return `${BACKGROUND_PROTOCOL}://${BACKGROUND_PROTOCOL_HOST}/${encodeURIComponent(ref)}`
  }

  /**
   * 标识 → 磁盘上的绝对路径。**只有这里能把标识变成路径**，并且全程只走 resolveBackgroundFile 的白名单。
   * 返回 null = 这个标识当前没有可用的图。
   */
  function locate(ref: string): string | null {
    const parsed = parseBackgroundRef(ref)
    if (!parsed) return null
    if (parsed.kind === 'none') return null
    if (parsed.kind === 'builtin') return resolveBackgroundFile(builtinDirectory, builtinFileName(parsed.key))
    return resolveBackgroundFile(storageDirectory, parsed.fileName)
  }

  /** 文件是不是真在而且**真的是图**（解得出头部）；解不出就当作"没有这张图"。 */
  function usable(path: string | null): boolean {
    if (!path || !existsSync(path)) return false
    try {
      if (!statSync(path).isFile()) return false
      return inspectImageBytes(readFileSync(path)) !== null
    } catch {
      return false
    }
  }

  /**
   * 当前状态。三件事一起算（顺序很重要）：
   *   1. 清单：两套内置图位恒在最前（缺图时 available=false，界面画占位），然后是导入的图；
   *   2. 生效值：库里存的能用就用库里的；不能用（没存过 / 存了坏值 / 图被删了）→ 回落内置默认；
   *   3. notice：只有"真的发生了回落且主人需要知道"时才给一句话，别的场合一律 null（不啰嗦）。
   */
  function listState(): BackgroundState {
    const stored = readBackgroundSetting(db)
    const slots: BackgroundSlot[] = [
      ...BUILTIN_BACKGROUND_KEYS.map((key) => builtinSlot(key)),
      ...readStoredFiles().map((file) => customSlot(file))
    ]

    const available = new Set(slots.filter((slot) => slot.available).map((slot) => slot.ref))
    const storedParsed = parseBackgroundRef(stored)

    // 【2026-10-13 修】`none` 必须**单独**放行，不能只靠 available.has() ——
    // "不用背景图"本来就不对应任何一张图，它永远不在 available 里，于是会被下面的回落逻辑
    // 当成"图丢了"，主人明明点了「不用背景图」，界面却回报"正在用内置默认图 + 找不到文件了"。
    // （这个 bug 是被 backgrounds/__tests__/runtime.test.ts 逮出来的：断言 select('none') 的生效值。）
    if (storedParsed && (storedParsed.kind === 'none' || available.has(storedParsed.ref))) {
      return { stored, effective: storedParsed.ref, slots, notice: null }
    }
    // 没存过：默认就是"不用背景图"（界面保持令牌底色），这不是异常，别提示主人
    if (stored === null) {
      return { stored: null, effective: NO_BACKGROUND, slots, notice: null }
    }

    const fallback = builtinRef(DEFAULT_BUILTIN_KEY)
    return {
      stored,
      // 库里是坏值时回落到"不用背景图"（值本身就不认识，拿它当内置选择会误导）；
      // 值是好的但图不在了（比如主人把导入的图删了）→ 回落到内置默认图位。
      effective: storedParsed ? fallback : NO_BACKGROUND,
      slots,
      notice: storedParsed
        ? `上次选的背景图（${describeRef(storedParsed.ref, slots)}）现在找不到文件了，已先回到默认图位。`
        : `数据库里存的背景图选择看不懂（${JSON.stringify(stored)}），已先按"不用背景图"处理，重新选一次就会覆盖掉。`
    }
  }

  /** 给主人看的一句人话描述（内置用主题名，导入的用备忘的原始文件名）。 */
  function describeRef(ref: string, slots: BackgroundSlot[]): string {
    return slots.find((slot) => slot.ref === ref)?.label ?? ref
  }

  function select(ref: unknown): BackgroundState {
    const parsed = parseBackgroundRef(ref)
    if (!parsed) {
      // 值非法：不写库、不返回假成功。渲染层只可能传标识，传别的就是 bug 或攻击。
      throw new Error('背景图标识不认识（只能是 none / builtin:mygo / builtin:mujica / custom:<文件名>）')
    }
    if (parsed.kind !== 'none' && !usable(locate(parsed.ref))) {
      throw new Error('这张背景图现在取不到（文件不在或不是有效图片），换一张再试')
    }
    writeBackgroundSetting(db, parsed.ref)
    return listState()
  }

  /**
   * 导入。三重校验，缺一不可：
   *   1. 体积：超过上限直接拒（避免一次误点把盘写满）；
   *   2. 扩展名：必须 png / jpg / webp；
   *   3. **魔术字节 + 头部结构**：光有扩展名不算数（把 myave.db 改名成 .png 必须被挡下）。
   * 通过后按内容哈希写进 storageDirectory：**同名 = 同内容，所以永远不覆盖主人的文件**。
   */
  function importFrom(sourceFile: string, originalName?: string): BackgroundState {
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
    if (stat.size <= 0) throw new Error('这个文件是空的，不是图片')
    if (stat.size > MAX_IMAGE_BYTES) {
      throw new Error(`图片太大了（${formatBytes(stat.size)}），上限是 ${formatBytes(MAX_IMAGE_BYTES)}`)
    }

    const displayName = originalName ?? sourceFile.split(/[\\/]/).pop() ?? '导入的图'
    const extension = extensionOf(displayName)
    if (extension === null) {
      throw new Error(`只支持 png / jpg / webp 三种图片，这个文件是 ${extensionOf(sourceFile) ?? '认不出的后缀'}`)
    }

    const bytes = readFileSync(sourceFile)
    const header = inspectImageBytes(bytes)
    if (!header) {
      throw new Error('这个文件的内容不是有效的 png / jpg / webp 图片（只看后缀不够，内容也要对得上）')
    }

    mkdirSync(storageDirectory, { recursive: true })
    const storedName = storedBackgroundFileName(bytes, header.extension)
    const target = resolveBackgroundFile(storageDirectory, storedName)
    if (!target) throw new Error('落盘文件名没通过校验，已中止导入') // 理论上不可达，宁可报错也别乱写

    // 同内容已经在了就不重写（内容寻址的意义就在这：重复导入不堆垃圾、不覆盖任何东西）
    if (!existsSync(target)) writeFileSync(target, bytes, { flag: 'wx' })
    labelOverrides.set(storedName, displayName)

    // 导入完**自动选中**：主人点了"导入"显然是想用它，还让他再点一下选中是多余的
    writeBackgroundSetting(db, customRef(storedName))
    return listState()
  }

  /** 删除一张导入的图。内置图位删不掉（那是随包资源，删了应用就少一个位上）。 */
  function remove(ref: unknown): BackgroundState {
    const parsed = parseBackgroundRef(ref)
    if (!parsed || parsed.kind === 'none') {
      throw new Error('要删的是哪一张？标识不认识')
    }
    if (parsed.kind === 'builtin') {
      throw new Error('两套内置默认图位不能删（可以换成用别的图，但位子要留着）')
    }
    const path = resolveBackgroundFile(storageDirectory, parsed.fileName)
    if (!path) throw new Error('这个文件名没通过校验，已中止删除')
    if (!existsSync(path)) throw new Error('这张图已经不在了（可能刚被删过）')

    unlinkSync(path)
    labelOverrides.delete(parsed.fileName)

    // 删掉的正好是正在用的那张 → 选择也得跟着落地，不能留一个指向空气的库值
    if (readBackgroundSetting(db) === parsed.ref) {
      writeBackgroundSetting(db, builtinRef(DEFAULT_BUILTIN_KEY))
    }
    return listState()
  }

  /**
   * 注册自定义协议：`myave-bg://image/<标识>`。
   *
   * 这里是渲染层唯一能取到图片字节的入口，所以它必须自己把关：
   *   - 地址形状只认 `myave-bg://image/<一个路径段>`，别的一律 null（→404）；
   *   - 标识交给 `resolveBackgroundFile` 白名单解析 → 也就是**永远只可能在
   *     assets/theme 或 <userData>/backgrounds 两个目录里**取文件；
   *   - 目录外的东西（`myave-bg://image/..%2F..%2Fdb%2Fmyave.db`、随便一个绝对路径）一律拒绝，返回 404。
   */
  function handleProtocolRequest(requestUrl: string): { body: Buffer; contentType: string } | null {
    const ref = parseProtocolUrl(requestUrl)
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
    register: () => registerProtocol(BACKGROUND_PROTOCOL, handleProtocolRequest)
  }
}

/**
 * 内容类型按**磁盘上那个真实文件**给（不看请求地址长什么样）。
 * 实现已抽到 `main/media/store.ts`（背景图与音乐共用），这里转出去保持原有引用不变。
 */
export function contentTypeOfFile(file: string): string {
  return sharedContentTypeOfFile(file)
}

/**
 * 解析协议地址，只接受 `myave-bg://image/<标识>` 这一种形状。
 * 实现走 `main/media/store.ts` 的 `parseMediaProtocolUrl`（形状规则与音乐协议共用一份）。
 */
export function parseProtocolUrl(requestUrl: string): string | null {
  return parseMediaProtocolUrl(requestUrl, {
    scheme: BACKGROUND_PROTOCOL,
    host: BACKGROUND_PROTOCOL_HOST,
    isAllowedRef: (ref) => parseBackgroundRef(ref) !== null
  })
}

/** 取文件名的扩展名（小写）；认不出返回 null。 */
export function extensionOf(name: string): 'png' | 'jpg' | 'jpeg' | 'webp' | null {  const match = /\.([A-Za-z0-9]+)$/.exec(name.trim())
  if (!match) return null
  const ext = match[1].toLowerCase()
  if (ext === 'png') return 'png'
  if (ext === 'jpg' || ext === 'jpeg') return 'jpg'
  if (ext === 'webp') return 'webp'
  return null
}

/** 给人看的体积（"3.4MB"这种），错误提示里要说清楚多大。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知大小'
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}
