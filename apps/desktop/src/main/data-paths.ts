/**
 * 壳层 · 数据路径解析（P2-T02）
 *
 * 为什么这段在壳层而不是数据层：
 *   - 路径里要出现 electron 的 `app.getAppPath()` / `process.resourcesPath`；
 *   - 分层定稿禁止数据层 import electron。
 * 所以：**壳层算路径，数据层只接路径**（data 层签名叫 OpenDatabaseOptions.file / .schema）。
 *
 * 库路径优先级（与 db/migrate.py 逐条一致，这样 Electron 与 Python 打开的是同一个库）：
 *   MYAVE_DB 环境变量  >  开发期 <仓库根>/db/myave.db  >  打包后 <userData>/myave.db
 * schema.sql 路径：
 *   开发期 = <仓库根>/db/schema.sql（从 cwd / appPath 往上找 .git 祖先）
 *   打包后 = <process.resourcesPath>/db/schema.sql（electron-builder 的 extraResources）
 *           找不到时再回落到仓库根，并给出清晰报错（见 resolveSchemaFile 的 existsSync 兜底）
 */
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/** 从 start 目录开始逐级往上找带 .git 的那一层 —— 它就是这个 monorepo 的根。 */
export function findRepoRoot(start: string): string | null {
  let dir = resolve(start)
  for (let hops = 0; hops < 24; hops += 1) {
    if (existsSync(join(dir, '.git'))) return dir
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
  return null
}

/** 解析仓库根：先看 appPath，再看 cwd，都找不到就返回 null（调用方负责给清晰报错）。 */
export function resolveRepoRoot(appPath: string, cwd: string = process.cwd()): string | null {
  return findRepoRoot(appPath) ?? findRepoRoot(cwd)
}

export interface ResolveSchemaOptions {
  /** 是否已打包（electron 的 app.isPackaged） */
  isPackaged: boolean
  /** process.resourcesPath（打包后才有意义） */
  resourcesPath: string
  /** electron 的 app.getAppPath() */
  appPath: string
  /** 当前工作目录（通常就是 apps/desktop） */
  cwd?: string
}

/**
 * 解析 schema.sql 的绝对路径。
 * 开发期故意从**仓库根**取（而不是从已构建的 out/ 里），保证读的就是那份唯一真相源。
 */
export function resolveSchemaFile(options: ResolveSchemaOptions): string {
  const { isPackaged, resourcesPath, appPath, cwd = process.cwd() } = options

  if (isPackaged) {
    const packaged = join(resourcesPath, 'db', 'schema.sql')
    if (existsSync(packaged)) return packaged
    // 打包版找不到就回落到源码树：只有开发机（在仓库里跑打包产物）才可能命中，
    // 真装机上没有仓库根，这里会返回一个不存在的路径，由数据层抛出清晰错误。
    const fallback = repoRelativeSchema(resolveRepoRoot(appPath, cwd))
    return fallback ?? packaged
  }

  const dev = repoRelativeSchema(resolveRepoRoot(appPath, cwd))
  if (dev) return dev
  // 最后兜底：appPath 往上两级的 db/schema.sql（apps/desktop -> apps -> 仓库根）
  return join(appPath, '..', '..', 'db', 'schema.sql')
}

function repoRelativeSchema(repoRoot: string | null): string | null {
  if (!repoRoot) return null
  const candidate = join(repoRoot, 'db', 'schema.sql')
  return existsSync(candidate) ? candidate : null
}

export interface ResolveDbFileOptions {
  /** 是否已打包 */
  isPackaged: boolean
  /** 打包后的用户数据目录（electron 的 app.getPath('userData')） */
  userDataPath: string
  /** electron 的 app.getAppPath() */
  appPath: string
  /** 当前工作目录 */
  cwd?: string
  /** 环境变量覆盖（测试注入用；默认读 process.env） */
  env?: NodeJS.ProcessEnv
}

/** 解析库文件绝对路径（优先级见文件头注释）。 */
export function resolveDbFile(options: ResolveDbFileOptions): string {
  const { isPackaged, userDataPath, appPath, cwd = process.cwd(), env = process.env } = options

  const override = (env.MYAVE_DB ?? '').trim()
  if (override !== '') return resolve(override)

  if (isPackaged) return join(userDataPath, 'myave.db')

  const repoRoot = resolveRepoRoot(appPath, cwd)
  if (repoRoot) return join(repoRoot, 'db', 'myave.db')
  // 兜底：按目录层级推（apps/desktop -> 仓库根）
  return join(appPath, '..', '..', 'db', 'myave.db')
}

/** 建库前确保父目录存在（开发期 db/ 一定在；打包版 userData 可能第一次用）。 */
export function ensureParentDir(file: string): void {
  const dir = dirname(file)
  if (existsSync(dir) && statSync(dir).isDirectory()) return
  mkdirSync(dir, { recursive: true })
}

export interface ResolveSeedDirOptions {
  isPackaged: boolean
  resourcesPath: string
  appPath: string
  cwd?: string
}

/**
 * 解析 `db/seed` 目录（首次启动播种用的那份 JSON）。
 * 打包版 = `<resourcesPath>/db/seed`（electron-builder 的 extraResources 落点）；
 * 开发版 = `<仓库根>/db/seed`。
 * 找不到时返回候选路径里"最该在的那个"，由数据层在读文件时报出清晰错误。
 */
export function resolveSeedDir(options: ResolveSeedDirOptions): string {
  const { isPackaged, resourcesPath, appPath, cwd = process.cwd() } = options

  if (isPackaged) {
    const packaged = join(resourcesPath, 'db', 'seed')
    if (existsSync(packaged)) return packaged
    const fallback = repoRelativeSeed(resolveRepoRoot(appPath, cwd))
    return fallback ?? packaged
  }

  const dev = repoRelativeSeed(resolveRepoRoot(appPath, cwd))
  if (dev) return dev
  return join(appPath, '..', '..', 'db', 'seed')
}

function repoRelativeSeed(repoRoot: string | null): string | null {
  if (!repoRoot) return null
  const candidate = join(repoRoot, 'db', 'seed')
  return existsSync(candidate) ? candidate : null
}

export interface ResolveBuiltinBackgroundDirOptions {
  isPackaged: boolean
  /** process.resourcesPath（打包后才有意义） */
  resourcesPath: string
  /** electron 的 app.getAppPath() */
  appPath: string
  cwd?: string
  /** 环境变量覆盖（自检注入用；默认读 process.env） */
  env?: NodeJS.ProcessEnv
}

/**
 * 解析**内置**背景图目录（P2-T06）。
 *
 * 里面只有两个名字：`bg-mygo.png` / `bg-mujica.png`（真的图由主人在 P6-T03 出）。
 * **2026-10-13 起这里是空的**：主人指示"需要插画的地方一律留空"，
 * 所以原先由 `docs/prep/make-placeholders.py` 生成的两张占位图已删掉，
 * 界面上按"正式图还没到位"画空位（这就是 P2-T06 要支持的"缺图有占位"状态）。
 * 主人出图后按同名放进来即可，文件名不用改。
 *
 * 优先级：
 *   `MYAVE_BG_BUILTIN_DIR`（自检注入用，生产环境不会设）  >  打包版 `<resourcesPath>/assets/theme`
 *   >  `appPath/assets/theme`（开发期 appPath 就是 apps/desktop）
 * 最后再回落到"最该在的那个"路径：**不在这里判存在**，
 * "缺图"是 P2-T06 明确要支持的状态（界面画占位），交给背景图运行时按文件判断。
 */
export function resolveBuiltinBackgroundDir(options: ResolveBuiltinBackgroundDirOptions): string {
  const { isPackaged, resourcesPath, appPath, env = process.env } = options

  const override = (env.MYAVE_BG_BUILTIN_DIR ?? '').trim()
  if (override !== '') return resolve(override)

  if (isPackaged) {
    const packaged = join(resourcesPath, 'assets', 'theme')
    if (existsSync(packaged)) return packaged
  }
  return join(appPath, 'assets', 'theme')
}

/** 解析**导入**背景图目录：固定在 `<userData>/backgrounds`（任务书硬要求）。 */
export function resolveBackgroundStorageDir(userDataPath: string): string {
  return join(userDataPath, 'backgrounds')
}

/**
 * 解析**内置**音乐目录（P2-T07）。
 *
 * 里面最多两个名字 × 三种扩展名：`theme-mygo.{mp3,wav,flac}` / `theme-mujica.{mp3,wav,flac}`
 * （曲子由主人选，P6-T04；选曲是审美决定，所以正式曲子到位前这里可以是空的，
 * 界面按"曲子还没到位"写清楚 —— 和背景图一个口径）。
 *
 * 优先级与背景图完全一致（同一套推导，免得两条路径规则漂移）：
 *   `MYAVE_AUDIO_BUILTIN_DIR`（自检注入用） > 打包版 `<resourcesPath>/assets/audio`
 *   > `appPath/assets/audio`。
 */
export function resolveBuiltinAudioDir(options: ResolveBuiltinBackgroundDirOptions): string {
  const { isPackaged, resourcesPath, appPath, env = process.env } = options

  const override = (env.MYAVE_AUDIO_BUILTIN_DIR ?? '').trim()
  if (override !== '') return resolve(override)

  if (isPackaged) {
    const packaged = join(resourcesPath, 'assets', 'audio')
    if (existsSync(packaged)) return packaged
  }
  return join(appPath, 'assets', 'audio')
}

/** 解析**导入**音乐目录：固定在 `<userData>/audio`。 */
export function resolveAudioStorageDir(userDataPath: string): string {
  return join(userDataPath, 'audio')
}

export interface ResolveShotsLibraryDirOptions {
  isPackaged: boolean
  /** electron 的 app.getPath('userData') */
  userDataPath: string
  appPath: string
  cwd?: string
  env?: NodeJS.ProcessEnv
}

/**
 * 解析**帧图库**的候选根目录（P3-T03）。
 *
 * 优先级：
 *   `MYAVE_SHOTS_DIR`（自检注入）  >  开发期 `<仓库根>/mygo/out`（里面有 shots 子目录）
 *   > 打包版 `<userData>/lines`（将来把帧图库拷进用户数据目录时才用得上）
 * 都没有就返回 null —— 界面按"还没选帧图目录"给引导，绝不猜一个路径硬读。
 *
 * 主人自己在界面上选的目录存在 settings（`lines.shotsDir`），优先级最高，判断在 IPC 层做
 * （那边有库；本文件只算"没有设置时用哪个"）。
 */
export function resolveShotsLibraryDir(options: ResolveShotsLibraryDirOptions): string | null {
  const { isPackaged, userDataPath, appPath, cwd = process.cwd(), env = process.env } = options

  const override = (env.MYAVE_SHOTS_DIR ?? '').trim()
  if (override !== '') return resolve(override)

  if (!isPackaged) {
    const repoRoot = resolveRepoRoot(appPath, cwd)
    if (repoRoot) {
      const out = join(repoRoot, 'mygo', 'out')
      if (existsSync(join(out, 'shots'))) return out
      const shots = join(out, 'shots')
      if (existsSync(shots)) return shots
    }
  }

  const packaged = join(userDataPath, 'lines')
  if (existsSync(join(packaged, 'shots'))) return packaged
  if (existsSync(packaged)) return packaged
  return null
}
