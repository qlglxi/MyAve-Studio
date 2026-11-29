/**
 * 数据层 · 迁移器（P2-T02）
 *
 * 与 `db/migrate.py` **同名同构**：同一个 `schema.sql`、同一张 `schema_version` 表
 * （列：version / applied_at / note）、同一套版本号（从 1 开始）、同一套 MIGRATIONS 表。
 * 意思是：Electron 与 Python 谁先跑都行，跑完的库状态一致，可以互相接手。
 *
 * 为什么用 TS 重写而不是 spawn python：
 *   打包后的应用里**没有 Python**，迁移必须能独立完成。
 *
 * 单一真相源仍然是 `db/schema.sql` —— 本文件里**没有一行建表 DDL**，
 * 六表的定义只存在于那一个文件里。
 */
import { readFileSync } from 'node:fs'
import type { Database as DatabaseType } from 'better-sqlite3'
import { readForeignKeys, readObjectSql, readTableColumns } from './introspect'

/** 本 TS 迁移器认识的最高 schema 版本；与 db/migrate.py 的 SCHEMA_VERSION 必须同步。 */
export const SCHEMA_VERSION = 1

/** 六张业务表（顺序固定：db_Status 的行数清单照这个顺序出，便于人眼对照 schema.sql）。 */
export const BUSINESS_TABLES = [
  'episodes',
  'lines',
  'characters',
  'sessions',
  'messages',
  'settings'
] as const

/** 期望存在的全文索引虚表名。 */
export const FTS_TABLE = 'lines_fts'

/**
 * 迁移清单 —— 与 db/migrate.py 的 MIGRATIONS 一一对应。
 * 加新版 = 在 db/schema.sql 里改结构 + 这里加一行 + 同步改 Python 侧 SCHEMA_VERSION。
 */
const MIGRATIONS: ReadonlyArray<{ version: number; note: string }> = [
  { version: 1, note: '初始六表 + 索引 + FTS5 + 同步触发器' }
]

/** FTS 分词器：trigram（首选）或 unicode61（本环境不支持 trigram 时的降级）。 */
export type FtsTokenizer = 'trigram' | 'unicode61'

/** 迁移结果，供主进程启动日志使用。 */
export interface MigrateResult {
  /** 本次实际应用的版本号（已是最新版时为空数组） */
  applied: number[]
  /** 迁移完成后的库版本 */
  version: number
  /** lines_fts 实际用的分词器 */
  tokenizer: FtsTokenizer
}

/** SQLite 抛出来的错误长这样：message 里带原因，code 里带 SQLITE_ 代码（如 SQLITE_CONSTRAINT_FOREIGNKEY）。 */
interface SqliteFailure extends Error {
  code?: string
}

function isSqliteError(err: unknown): err is SqliteFailure {
  return err instanceof Error && err.name === 'SqliteError'
}

/**
 * 探测本机 SQLite 是否支持 FTS5 的 trigram 分词器（与 db/migrate.py 的 supports_trigram 同义）。
 * 探测用临时表，结束即 DROP；失败分两种：
 *   - 报 "unknown tokenizer" = 环境确实不支持 → 返回 false，走 unicode61 降级；
 *   - 其它错误（比如库根本没编 FTS5）= 真故障 → 抛出去，别拿降级把问题盖住。
 */
export function supportsTrigram(db: DatabaseType): boolean {
  try {
    db.exec("CREATE VIRTUAL TABLE temp.__myave_trigram_probe USING fts5(x, tokenize='trigram')")
    db.exec('DROP TABLE temp.__myave_trigram_probe')
    return true
  } catch (err: unknown) {
    if (isSqliteError(err) && /unknown tokenizer/i.test(err.message)) return false
    throw err
  }
}

/** 读 schema.sql 原文；不可达时给出「下一步该怎么办」的清晰错误。 */
export function readSchemaSql(schemaPath: string): string {
  try {
    return readFileSync(schemaPath, 'utf-8')
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err)
    throw new Error(
      `读不到 schema.sql：${schemaPath}\n` +
        '  开发期应为 <仓库根>/db/schema.sql；打包后应为 <resources>/db/schema.sql。\n' +
        `  原始错误：${reason}`
    )
  }
}

/** 建 schema_version（幂等）；与 db/migrate.py 的 ensure_version_table 逐字同构。 */
export function ensureVersionTable(db: DatabaseType): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (
             version    INTEGER PRIMARY KEY,
             applied_at TEXT NOT NULL DEFAULT (datetime('now')),
             note       TEXT
           )`)
}

/** 当前库版本：0 = 空库（还没跑过任何迁移）。 */
export function currentVersion(db: DatabaseType): number {
  ensureVersionTable(db)
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as
    | { v: number | null }
    | undefined
  return row && row.v !== null ? Number(row.v) : 0
}

/**
 * 执行 schema.sql 建库/升级（幂等：整份 DDL 全是 CREATE ... IF NOT EXISTS）。
 * @returns 实际使用的 FTS 分词器
 */
export function applySchema(db: DatabaseType, schemaSql: string): FtsTokenizer {
  const tokenizer: FtsTokenizer = supportsTrigram(db) ? 'trigram' : 'unicode61'
  const ddl =
    tokenizer === 'trigram' ? schemaSql : schemaSql.replace(/tokenize='trigram'/g, "tokenize='unicode61'")
  db.exec(ddl)
  return tokenizer
}

/**
 * 建库 / 升级，与 db/migrate.py 的 migrate() 行为对齐。
 * 只在确实有版本要上时才开事务；DDL 与 schema_version 落库同生共死。
 */
export function migrate(db: DatabaseType, schemaSql: string): MigrateResult {
  const before = currentVersion(db)
  const applied: number[] = []
  let tokenizer: FtsTokenizer = before === 0 ? 'trigram' : readTokenizer(db)

  const pending = MIGRATIONS.filter((m) => m.version > before)
  if (pending.length > 0) {
    try {
      db.exec('BEGIN')
      for (const step of pending) {
        tokenizer = applySchema(db, schemaSql)
        db.prepare(
          "INSERT OR REPLACE INTO schema_version(version, applied_at, note) VALUES (?, datetime('now'), ?)"
        ).run(step.version, step.note)
        applied.push(step.version)
      }
      db.exec('COMMIT')
    } catch (err: unknown) {
      if (!db.inTransaction) throw err
      db.exec('ROLLBACK')
      throw new Error(
        `迁移失败（已回滚，库保持迁移前状态）：${err instanceof Error ? err.message : String(err)}`
      )
    }
  }

  return { applied, version: currentVersion(db), tokenizer }
}

/** 从 sqlite_master 里读出 lines_fts 实际用的分词器（库已存在时用）。 */
export function readTokenizer(db: DatabaseType): FtsTokenizer {
  const sql = readObjectSql(db, FTS_TABLE)
  return sql.includes("'unicode61'") ? 'unicode61' : 'trigram'
}

// ---------------------------------------------------------------------------
// 自检探针（给启动检查与冒烟用；都在 SAVEPOINT 里跑，结束即回滚，不留痕）
// ---------------------------------------------------------------------------

/** 外键硬证据：真插一条非法 episode_id，看是不是被 SQLite 拒绝。 */
export function verifyForeignKeys(db: DatabaseType): boolean {
  if (!foreignKeysOn(db)) return false
  if (!linesHasColumn(db, 'episode_id')) return false
  if (!linesReferencesEpisodes(db)) return false

  db.exec('SAVEPOINT myave_fk_probe')
  try {
    db.prepare(
      'INSERT INTO lines(episode_id, start_ms, end_ms, text) VALUES (?, 0, 1, ?)'
    ).run(999999999, '__fk_probe__')
    return false // 竟然插进去了 = 外键没生效
  } catch (err: unknown) {
    if (isSqliteError(err) && /FOREIGN KEY constraint failed/i.test(err.message)) return true
    throw err
  } finally {
    db.exec('ROLLBACK TO myave_fk_probe')
    db.exec('RELEASE myave_fk_probe')
  }
}

/**
 * FTS 链路证据：插一条台词 → 从 lines_fts MATCH 到它 → 回滚。
 * 空库也能跑（自己临时补一条 episode，同样在 SAVEPOINT 里）。
 */
export function verifyFtsRoundTrip(db: DatabaseType): boolean {
  db.exec('SAVEPOINT myave_fts_probe')
  try {
    const hit = db.prepare('SELECT id FROM episodes LIMIT 1').get() as { id: number } | undefined
    let episodeId: number
    if (hit) {
      episodeId = hit.id
    } else {
      const info = db
        .prepare("INSERT INTO episodes(series, episode_no, title) VALUES ('mygo', 13, '__probe__')")
        .run()
      episodeId = Number(info.lastInsertRowid)
    }
    const info = db
      .prepare('INSERT INTO lines(episode_id, start_ms, end_ms, text) VALUES (?, 0, 1, ?)')
      .run(episodeId, '春日影与灯')
    const probeId = Number(info.lastInsertRowid)
    const rows = db
      .prepare(`SELECT rowid AS id FROM ${FTS_TABLE} WHERE ${FTS_TABLE} MATCH ?`)
      .all('春日影') as Array<{ id: number }>
    return rows.some((r) => Number(r.id) === probeId)
  } finally {
    db.exec('ROLLBACK TO myave_fts_probe')
    db.exec('RELEASE myave_fts_probe')
  }
}

/** PRAGMA foreign_keys 在本连接上的实际取值。 */
export function foreignKeysOn(db: DatabaseType): boolean {
  const row = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys?: unknown } | undefined
  return Boolean(row && Object.values(row)[0])
}

/** 列清单，用于确认 lines 的字段齐全。 */
export function tableColumns(db: DatabaseType, table: string): string[] {
  return readTableColumns(db, table)
}

function linesHasColumn(db: DatabaseType, column: string): boolean {
  return readTableColumns(db, 'lines').includes(column)
}

/** lines 表定义里是否真的声明了指向 episodes 的外键（防止「探针通过但压根没建 FK」）。 */
function linesReferencesEpisodes(db: DatabaseType): boolean {
  return readForeignKeys(db, 'lines').some((fk) => fk.table === 'episodes' && fk.from === 'episode_id')
}
