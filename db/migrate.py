"""MyAve Studio 主库建库 / 升级脚本（幂等，可反复执行）。

用法：
    python db/migrate.py                 # 建库或升级到最新版，并自检
    python db/migrate.py --check         # 只自检，一个字都不改库
    python db/migrate.py --status        # 只看当前版本与库对象清单
    python db/migrate.py --rebuild-fts   # 重建 lines_fts（批量导入台词后跑）
    python db/migrate.py --db <路径>     # 指定库文件

库路径优先级：--db  >  环境变量 MYAVE_DB  >  <仓库根>/db/myave.db
（开发期落仓库根；打包后的正式版才落 %LOCALAPPDATA%\\MyAveStudio\\myave.db）

单一真相源是 db/schema.sql：改结构 = 改 schema.sql + 升 SCHEMA_VERSION + 加一条 MIGRATIONS。
"""
from __future__ import annotations

import argparse
import os
import sqlite3
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SCHEMA_PATH = Path(__file__).resolve().parent / "schema.sql"
DEFAULT_DB = REPO / "db" / "myave.db"

SCHEMA_VERSION = 1

BUSINESS_TABLES = ("episodes", "lines", "characters", "sessions", "messages", "settings")

REQUIRED_INDEXES = ("idx_lines_episode_start", "idx_lines_character", "idx_messages_session")

# 每条台词必须有的列：说明书字段 + 从 mygo 继承的好字段
REQUIRED_LINE_COLUMNS = (
    "id", "ext_id", "episode_id", "character_id", "start_ms", "end_ms", "text",
    "mid_ms", "duration_ms", "alt", "speaker", "style", "kind", "shot",
    "importance", "analysis", "source",
)

REQUIRED_TRIGGERS = ("lines_fts_ai", "lines_fts_ad", "lines_fts_au")


# --------------------------------------------------------------------------- #
# 连接与能力探测
# --------------------------------------------------------------------------- #
def resolve_db_path(arg: str | None) -> Path:
    if arg:
        return Path(arg).expanduser().resolve()
    env = os.environ.get("MYAVE_DB")
    if env:
        return Path(env).expanduser().resolve()
    return DEFAULT_DB


def connect(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), isolation_level=None)  # 自己管事务
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def supports_trigram(conn: sqlite3.Connection) -> bool:
    try:
        conn.execute("CREATE VIRTUAL TABLE temp.__probe USING fts5(x, tokenize='trigram')")
        conn.execute("DROP TABLE temp.__probe")
        return True
    except sqlite3.Error:
        return False


def fts_tokenizer(conn: sqlite3.Connection) -> str:
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='lines_fts'"
    ).fetchone()
    sql = (row["sql"] or "") if row else ""
    for tok in ("trigram", "unicode61", "ascii", "porter"):
        if f"'{tok}'" in sql:
            return tok
    return "unknown"


# --------------------------------------------------------------------------- #
# 迁移
# --------------------------------------------------------------------------- #
def ensure_version_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        """CREATE TABLE IF NOT EXISTS schema_version (
               version    INTEGER PRIMARY KEY,
               applied_at TEXT NOT NULL DEFAULT (datetime('now')),
               note       TEXT
           )"""
    )


def current_version(conn: sqlite3.Connection) -> int:
    ensure_version_table(conn)
    row = conn.execute("SELECT MAX(version) AS v FROM schema_version").fetchone()
    return int(row["v"]) if row and row["v"] is not None else 0


def apply_schema(conn: sqlite3.Connection) -> str:
    """执行 schema.sql；环境不支持 trigram 时把分词器降级成 unicode61。"""
    ddl = SCHEMA_PATH.read_text(encoding="utf-8")
    tokenizer = "trigram"
    if not supports_trigram(conn):
        ddl = ddl.replace("tokenize='trigram'", "tokenize='unicode61'")
        tokenizer = "unicode61（本环境无 trigram，已降级）"
    conn.executescript(ddl)
    return tokenizer


MIGRATIONS: list[tuple[int, str, str]] = [
    (1, "初始六表 + 索引 + FTS5 + 同步触发器", "apply_schema"),
]


def migrate(conn: sqlite3.Connection) -> tuple[list[int], str]:
    """返回 (本次应用的版本号, 分词器说明)。"""
    ver = current_version(conn)
    applied: list[int] = []
    tokenizer = fts_tokenizer(conn) if ver else "trigram"
    for version, note, action in MIGRATIONS:
        if version <= ver:
            continue
        if action == "apply_schema":
            tokenizer = apply_schema(conn)
        else:
            raise RuntimeError(f"未知迁移动作 {action}")
        conn.execute(
            "INSERT OR REPLACE INTO schema_version(version, applied_at, note) VALUES (?, datetime('now'), ?)",
            (version, note),
        )
        applied.append(version)
    return applied, tokenizer


def rebuild_fts(conn: sqlite3.Connection) -> int:
    """把 lines 全量重建进 lines_fts（内容外挂表的标准重建方式）。"""
    conn.execute("INSERT INTO lines_fts(lines_fts) VALUES ('rebuild')")
    return conn.execute("SELECT count(*) AS n FROM lines_fts").fetchone()["n"]


# --------------------------------------------------------------------------- #
# 自检
# --------------------------------------------------------------------------- #
def verify(conn: sqlite3.Connection) -> list[tuple[bool, str]]:
    checks: list[tuple[bool, str]] = []

    def add(ok: bool, msg: str) -> None:
        checks.append((bool(ok), msg))

    names = {r["name"] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    missing = [t for t in BUSINESS_TABLES if t not in names]
    add(not missing, f"六张业务表齐全（缺：{missing or '无'}）")

    cols = {r["name"] for r in conn.execute("PRAGMA table_info(lines)")}
    miss_cols = [c for c in REQUIRED_LINE_COLUMNS if c not in cols]
    add(not miss_cols, f"lines 字段齐全（说明书字段 + mygo 字段；缺：{miss_cols or '无'}）")

    idx = {r["name"] for r in conn.execute(
        "SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'")}
    miss_idx = [i for i in REQUIRED_INDEXES if i not in idx]
    add(not miss_idx, f"三条必需索引存在（缺：{miss_idx or '无'}）")

    add("lines_fts" in names, "FTS5 虚表 lines_fts 存在")
    trig = {r["name"] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='trigger'")}
    miss_trig = [t for t in REQUIRED_TRIGGERS if t not in trig]
    add(not miss_trig, f"FTS 同步触发器齐全（缺：{miss_trig or '无'}，分词器 {fts_tokenizer(conn)}）")

    # 外键真的拦得住（全程 SAVEPOINT，不留痕）
    conn.execute("SAVEPOINT fk_probe")
    try:
        conn.execute("INSERT INTO lines(episode_id, start_ms, end_ms, text) VALUES (999999, 0, 1, 'probe')")
        add(False, "外键约束未生效：非法 episode_id 竟然插进去了")
    except sqlite3.IntegrityError:
        add(True, "外键约束生效（插入非法 episode_id 被拒）")
    finally:
        conn.execute("ROLLBACK TO fk_probe")
        conn.execute("RELEASE fk_probe")

    # FTS 真能从 lines 里查到（触发器同步路径）
    # 注意：探针别去插"固定集号"的 episodes —— 库里一旦灌过 seed，(mygo,13) 就撞唯一约束。
    # 有现成集数就复用，没有（空库）才临时插一条，而且整段都在 SAVEPOINT 里，结束即回滚。
    conn.execute("SAVEPOINT fts_probe")
    try:
        row = conn.execute("SELECT id FROM episodes LIMIT 1").fetchone()
        if row is None:
            conn.execute("INSERT INTO episodes(series, episode_no, title) VALUES ('mygo', 13, '__probe__')")
            ep = conn.execute("SELECT last_insert_rowid() AS id").fetchone()["id"]
        else:
            ep = row["id"]
        conn.execute(
            "INSERT INTO lines(episode_id, start_ms, end_ms, text) VALUES (?, 0, 1, '春日影与灯')", (ep,)
        )
        probe_id = conn.execute("SELECT last_insert_rowid() AS id").fetchone()["id"]
        hits = [r["rowid"] for r in conn.execute(
            "SELECT rowid FROM lines_fts WHERE lines_fts MATCH '春日影'")]
        add(probe_id in hits, f"FTS 检索链路可用（新插入的台词能被 MATCH 到，命中 {len(hits)} 行）")
        two = conn.execute("SELECT rowid FROM lines_fts WHERE lines_fts MATCH '春日'").fetchall()
        add(len(two) == 0, "trigram 两字查询确实返回 0（search.py 必须降级 LIKE，这条是留证）")
    except sqlite3.Error as exc:
        add(False, f"FTS 检索失败：{exc}")
    finally:
        conn.execute("ROLLBACK TO fts_probe")
        conn.execute("RELEASE fts_probe")

    integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
    add(integrity == "ok", f"PRAGMA integrity_check = {integrity}")

    return checks


# --------------------------------------------------------------------------- #
# 命令
# --------------------------------------------------------------------------- #
def print_status(conn: sqlite3.Connection, db_path: Path) -> None:
    print(f"库文件    : {db_path}")
    print(f"schema 版本: {current_version(conn)}（脚本最新 {SCHEMA_VERSION}）")
    print(f"FTS 分词器 : {fts_tokenizer(conn)}")
    for label, sql in (
        ("表", "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"),
        ("索引", "SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name"),
        ("触发器", "SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name"),
    ):
        rows = [r["name"] for r in conn.execute(sql)]
        print(f"{label:9s}: {', '.join(rows) if rows else '（无）'}")
    for t in BUSINESS_TABLES:
        try:
            n = conn.execute(f"SELECT count(*) AS n FROM {t}").fetchone()["n"]
            print(f"  {t:<12s} {n} 行")
        except sqlite3.Error:
            pass


def report(checks: list[tuple[bool, str]]) -> bool:
    for ok, msg in checks:
        print(f"  [{'OK  ' if ok else 'FAIL'}] {msg}")
    return all(ok for ok, _ in checks)


def main() -> int:
    ap = argparse.ArgumentParser(description="MyAve Studio 主库建库/升级（幂等）")
    ap.add_argument("--db", help="库文件路径，默认 <仓库>/db/myave.db")
    ap.add_argument("--check", action="store_true", help="只自检，不改库")
    ap.add_argument("--status", action="store_true", help="只看当前状态")
    ap.add_argument("--rebuild-fts", action="store_true", help="重建 lines_fts")
    args = ap.parse_args()

    db_path = resolve_db_path(args.db)

    if args.check and not db_path.exists():
        print(f"[FAIL] 库不存在：{db_path}（先跑一次 python db/migrate.py）")
        return 1
    if not SCHEMA_PATH.exists():
        print(f"[FAIL] 找不到 {SCHEMA_PATH}")
        return 2

    conn = connect(db_path)
    try:
        if args.status:
            print_status(conn, db_path)
            return 0

        if args.check:
            print(f"自检 {db_path}")
            return 0 if report(verify(conn)) else 1

        applied, tokenizer = migrate(conn)
        if applied:
            print(f"建库/升级完成 {db_path}")
            print(f"  本次应用版本: {applied}   FTS 分词器: {tokenizer}")
        else:
            print(f"已是最新版（{current_version(conn)}），无需升级：{db_path}")

        if args.rebuild_fts:
            n = rebuild_fts(conn)
            print(f"  已重建 lines_fts，索引 {n} 条")

        print("自检：")
        ok = report(verify(conn))
        return 0 if ok else 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
