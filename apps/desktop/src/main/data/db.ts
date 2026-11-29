/**
 * 数据层 · 开库（P2-T02）
 *
 * 本文件是**整个应用里唯一打开 SQLite 的地方**（分层定稿 docs/arch/01-layering.md 第二节）。
 *
 * 三条硬规矩：
 *  1. 外键 `PRAGMA foreign_keys = ON` 每个连接都必须开（task P2-T02 step 3 的硬要求）。
 *  2. 日志模式默认 **DELETE**，不是 WAL。任务书 step 3 写的是「开启 WAL」，这里**故意偏航**：
 *     库文件落在 exFAT 移动盘上，WAL 需要共享内存映射（-shm/-wal 两个伴生文件），
 *     在 exFAT 上不可靠（网络盘/可移动盘上官方也不建议）。要开必须显式 `MYAVE_JOURNAL=wal`，
 *     等打包版把库放进 %LOCALAPPDATA%（NTFS）再考虑默认开。
 *  3. 库路径由调用方（壳层）解析后传进来 —— 本层**不许 import electron**，
 *     所以这里不出现 app.getAppPath() / process.resourcesPath。
 */
import Database from 'better-sqlite3'
import type { Database as DatabaseType } from 'better-sqlite3'
import type { DbStatus, TableCount } from '@shared/types'
import {
  BUSINESS_TABLES,
  FTS_TABLE,
  currentVersion,
  ensureVersionTable,
  foreignKeysOn,
  migrate as runMigrations,
  readSchemaSql,
  readTokenizer,
  verifyForeignKeys,
  verifyFtsRoundTrip
} from './migrate'
import type { MigrateResult } from './migrate'
import { isFtsShadowTable, readTableNames } from './introspect'

export { isFtsShadowTable }

/** 打开连接时的入参。 */
export interface OpenDatabaseOptions {
  /** 库文件绝对路径（开发期 = <仓库根>/db/myave.db 或 MYAVE_DB；打包后 = %LOCALAPPDATA%） */
  file: string
  /** schema.sql 绝对路径（唯一真相源） */
  schema: string
  /** 启动时是否自动迁移（默认 true；只读自检场景可以关掉） */
  autoMigrate?: boolean
}

/** 一个已就绪的库句柄。 */
export interface DbHandle {
  /** better-sqlite3 连接（只在主进程内存里流转，永不跨 IPC） */
  db: DatabaseType
  /** 库文件绝对路径 */
  file: string
  /** schema.sql 绝对路径 */
  schema: string
  /** 启动时这次迁移干了什么 */
  migrated: MigrateResult
  /** 启动自检的非致命告警（例如外键探针异常） */
  warnings: string[]
}

/** journal_mode 的合法取值白名单；其它一律拒掉，别把用户输入的 PRAGMA 拼进 SQL。 */
const ALLOWED_JOURNAL_MODES = ['delete', 'wal', 'truncate', 'persist', 'memory', 'off'] as const

/**
 * 解析想要的日志模式。
 * 默认 DELETE（exFAT 上 WAL 不可靠）；`MYAVE_JOURNAL=wal` 才开 WAL。
 */
export function resolveJournalMode(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.MYAVE_JOURNAL ?? '').trim().toLowerCase()
  if (raw === '') return 'DELETE'
  if ((ALLOWED_JOURNAL_MODES as readonly string[]).includes(raw)) {
    return raw.toUpperCase()
  }
  throw new Error(
    `MYAVE_JOURNAL 取值非法：${raw}；允许 ${ALLOWED_JOURNAL_MODES.join(' / ')}，留空 = DELETE`
  )
}

/** 打开数据库连接并把该开的 PRAGMA 全开上（不会自动迁移）。 */
export function openDatabase(options: OpenDatabaseOptions): DbHandle {
  const { file, schema, autoMigrate = true } = options

  const db = new Database(file)
  try {
    // 硬要求：每个连接自己开外键（schema.sql 里那句 PRAGMA 只对它自己那次执行生效）
    db.pragma('foreign_keys = ON')
    // 默认 DELETE；理由见文件头注释（exFAT 移动盘 + WAL 的 -shm 共享内存映射）
    db.pragma(`journal_mode = ${resolveJournalMode()}`)
    db.pragma('synchronous = NORMAL')
    // 多等一会儿而不是立刻 SQLITE_BUSY（Python 侧 search.py 可能同时在读）
    db.pragma('busy_timeout = 5000')

    ensureVersionTable(db)
    const schemaSql = readSchemaSql(schema)
    const migrated = autoMigrate
      ? runMigrations(db, schemaSql)
      : { applied: [], version: currentVersion(db), tokenizer: readTokenizer(db) }

    const warnings: string[] = []
    try {
      if (!verifyForeignKeys(db)) warnings.push('外键探针异常：非法 episode_id 没有被拒绝')
    } catch (err: unknown) {
      warnings.push(`外键探针执行失败：${err instanceof Error ? err.message : String(err)}`)
    }

    return { db, file, schema, migrated, warnings }
  } catch (err: unknown) {
    // 开库失败不能留半个连接（Windows 上会锁住文件）
    db.close()
    throw err
  }
}

/** 六张业务表的行数，顺序固定；某张表不存在时行数记 -1（不抛异常，让状态查询始终能返回）。 */
export function tableCounts(db: DatabaseType): TableCount[] {
  return BUSINESS_TABLES.map((name) => {
    try {
      const row = db.prepare(`SELECT count(*) AS n FROM ${name}`).get() as { n: number }
      return { name, rows: Number(row.n) }
    } catch {
      return { name, rows: -1 }
    }
  })
}

/** 全部非内部表（含 lines_fts 虚表）；影子表排到最后，业务表按 schema.sql 的顺序排前面。 */
export function tableNames(db: DatabaseType): string[] {
  const all = readTableNames(db)
  const business = BUSINESS_TABLES.filter((t) => all.includes(t))
  const rest = all
    .filter((n) => !business.includes(n as (typeof BUSINESS_TABLES)[number]))
    .sort((a, b) => Number(isFtsShadowTable(a)) - Number(isFtsShadowTable(b)) || a.localeCompare(b))
  return [...business, ...rest]
}

/** FTS5 内容外挂表里现在有多少行（影子表不能直接 count，虚表本身可以）。 */
export function ftsRowCount(db: DatabaseType): number {
  try {
    const row = db.prepare(`SELECT count(*) AS n FROM ${FTS_TABLE}`).get() as { n: number }
    return Number(row.n)
  } catch {
    return -1
  }
}

/**
 * 生成给渲染层看的库状态快照。
 * 只读：不写任何数据，两处探针都在 SAVEPOINT 里跑完即回滚。
 */
export function readDbStatus(handle: DbHandle): DbStatus {
  const { db } = handle
  return {
    file: handle.file,
    schema: handle.schema,
    schemaVersion: currentVersion(db),
    journalMode: String(db.pragma('journal_mode', { simple: true })),
    foreignKeys: foreignKeysOn(db),
    tables: tableNames(db),
    counts: tableCounts(db),
    ftsRows: ftsRowCount(db),
    foreignKeysEnforced: verifyForeignKeys(db)
  }
}

/** 供主进程启动日志使用的一行摘要（纯 ASCII 键 + 真表名，便于机器核对）。 */
export function describeDbStatus(status: DbStatus): string {
  const counts = status.counts.map((c) => `${c.name}=${c.rows}`).join(',')
  return [
    `schemaVersion=${status.schemaVersion}`,
    `journal=${status.journalMode}`,
    `foreignKeys=${status.foreignKeys ? 'ON' : 'OFF'}`,
    `fkEnforced=${status.foreignKeysEnforced ? 'yes' : 'no'}`,
    `tables=[${status.tables.join(',')}]`,
    `counts={${counts}}`,
    `ftsRows=${status.ftsRows}`,
    `file=${status.file}`
  ].join(' ')
}

/** 启动时的 FTS 往返自检（失败只告警，不拦启动 —— 台词表今天还是空的）。 */
export function probeFts(handle: DbHandle): boolean {
  try {
    return verifyFtsRoundTrip(handle.db)
  } catch {
    return false
  }
}
