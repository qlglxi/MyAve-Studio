/**
 * 数据层 · schema 自省（P2-T02）
 *
 * 从 sqlite_master / PRAGMA 里读库的「结构事实」：有哪些表、有哪些列、外键指向哪……
 * 只读，不写库。db.ts、migrate.ts 与自检脚本都用这里的函数，避免同一段 PRAGMA 抄两遍。
 */
import type { Database as DatabaseType } from 'better-sqlite3'

/** 全部非 SQLite 内部表（含 lines_fts 虚表及其影子表）。 */
export function readTableNames(db: DatabaseType): string[] {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>
  return rows.map((r) => r.name)
}

/** 表存在与否。 */
export function hasTable(db: DatabaseType, name: string): boolean {
  const row = db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) as { ok: number } | undefined
  return row !== undefined
}

/** 列清单（按 schema 里的顺序）。 */
export function readTableColumns(db: DatabaseType, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  return rows.map((r) => r.name)
}

/** 表上的外键清单：指向哪张表、用哪个列。 */
export function readForeignKeys(
  db: DatabaseType,
  table: string
): Array<{ table: string; from: string; to: string }> {
  const rows = db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{
    table: string
    from: string
    to: string
  }>
  return rows.map((r) => ({ table: r.table, from: r.from, to: r.to }))
}

/** 索引清单（不含 SQLite 内部自动索引）。 */
export function readIndexNames(db: DatabaseType): string[] {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>
  return rows.map((r) => r.name)
}

/** 触发器清单。 */
export function readTriggerNames(db: DatabaseType): string[] {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as Array<{
    name: string
  }>
  return rows.map((r) => r.name)
}

/** 某个对象（表 / 虚表）的原始建表 SQL，用来判断 lines_fts 用的哪个分词器。 */
export function readObjectSql(db: DatabaseType, name: string): string {
  const row = db.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(name) as
    | { sql: string | null }
    | undefined
  return row?.sql ?? ''
}

/**
 * FTS5 的影子表（lines_fts_data / _idx / _docsize / _config）：
 * 它们是 FTS 自己维护的内部表，既不算业务表、也不能直接 count，列清单时要排掉。
 */
export function isFtsShadowTable(name: string): boolean {
  return name.startsWith('lines_fts_')
}
