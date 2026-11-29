# -*- coding: utf-8 -*-
"""数据访问层：唯一开库入口。

规矩（对齐桌面端 src/main/data/db.ts）：
  1. 全进程只读同一份 schema.sql 描述出来的库，不在这里建表、不在这里写 DDL；
  2. 每个连接自己开 PRAGMA foreign_keys，SQLite 的外键是连接级开关；
  3. 查询一律走参数绑定，路由层拿不到任何 SQL 拼接权；
  4. 库路径优先级：--db 参数 > 环境变量 MYAVE_DB > <仓库>/db/myave.db。
"""
from __future__ import annotations

import os
import sqlite3
import threading
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]          # E:\916
DEFAULT_DB = REPO / "db" / "myave.db"
DEFAULT_SHOTS = REPO / "mygo" / "out" / "shots"

_lock = threading.RLock()


def resolve_db_path(explicit: str | None = None) -> Path:
    if explicit:
        return Path(explicit).expanduser().resolve()
    env = os.environ.get("MYAVE_DB")
    if env:
        return Path(env).expanduser().resolve()
    return DEFAULT_DB


def resolve_shots_dir(explicit: str | None = None) -> Path:
    if explicit:
        return Path(explicit).expanduser().resolve()
    env = os.environ.get("MYAVE_SHOTS")
    if env:
        return Path(env).expanduser().resolve()
    return DEFAULT_SHOTS


def connect(db_path: Path) -> sqlite3.Connection:
    """开一个只读友好的连接；写操作由调用方显式 begin。"""
    if not db_path.exists():
        raise FileNotFoundError(f"库文件不存在：{db_path}")
    conn = sqlite3.connect(db_path, timeout=5, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    # 开发盘是 exFAT，WAL 要共享内存映射，保持默认 DELETE（与 db/README.md 第五节一致）
    return conn


class Database:
    """一个连接 + 一把锁。HTTP 是多线程的，sqlite3 连接不能并发写。"""

    def __init__(self, db_path: Path):
        self.path = db_path
        self.conn = connect(db_path)

    def query(self, sql: str, params: tuple | list = ()) -> list[dict]:
        with _lock:
            return [dict(r) for r in self.conn.execute(sql, params).fetchall()]

    def one(self, sql: str, params: tuple | list = ()) -> dict | None:
        rows = self.query(sql, params)
        return rows[0] if rows else None

    def scalar(self, sql: str, params: tuple | list = ()):
        row = self.one(sql, params)
        return list(row.values())[0] if row else None

    def execute(self, sql: str, params: tuple | list = ()) -> int:
        with _lock:
            cur = self.conn.execute(sql, params)
            self.conn.commit()
            return cur.rowcount

    def close(self) -> None:
        with _lock:
            self.conn.close()


def db_summary(db: Database) -> dict:
    """给 /api/health 用的库体检：版本、表数、六表行数。"""
    tables = db.query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' "
        "AND name NOT LIKE '%_fts_%' ORDER BY name"
    )
    counts = {}
    for t in ("episodes", "characters", "lines", "sessions", "messages", "settings"):
        try:
            counts[t] = db.scalar(f"SELECT count(*) FROM {t}")
        except sqlite3.Error:
            counts[t] = None
    version = db.one("SELECT version, applied_at, note FROM schema_version ORDER BY version DESC LIMIT 1")
    return {
        "path": str(db.path),
        "size_bytes": db.path.stat().st_size if db.path.exists() else 0,
        "schema_version": version,
        "tables": [t["name"] for t in tables],
        "counts": counts,
    }
