"""episodes 表初始化：两季各 13 集，共 26 行（P1-T04）。

数据源：db/seed/episodes.json（title / air_date 故意留 null —— 集标题与播出日期
留到 P3-T06 剧情浏览时再补，本任务只负责"集数骨架 + 唯一约束"）。

幂等：靠 (series, episode_no) 的唯一约束做 upsert，重复跑不会多出重复行。

用法：
    python db/seed_episodes.py                    # 灌进 <仓库>/db/myave.db
    python db/seed_episodes.py --db <路径>        # 指定库
    python db/seed_episodes.py --check            # 只校验，不写
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))

from migrate import connect, resolve_db_path  # noqa: E402  （同目录，复用库路径与连接约定）

SEED = Path(__file__).resolve().parent / "seed" / "episodes.json"
SERIES = ("mygo", "avemujica")
PER_SERIES = 13


def load_seed() -> list[dict]:
    rows = json.loads(SEED.read_text(encoding="utf-8"))
    problems: list[str] = []

    if len(rows) != len(SERIES) * PER_SERIES:
        problems.append(f"条数应为 {len(SERIES) * PER_SERIES}，实际 {len(rows)}")

    seen: set[tuple[str, int]] = set()
    for r in rows:
        key = (r.get("series"), r.get("episode_no"))
        if key[0] not in SERIES:
            problems.append(f"未知系列 {key[0]!r}")
        if not isinstance(key[1], int) or not 1 <= key[1] <= PER_SERIES:
            problems.append(f"集号越界 {key[1]!r}")
        if key in seen:
            problems.append(f"重复的 (series, episode_no) = {key}")
        seen.add(key)

    for s in SERIES:
        nos = sorted(r["episode_no"] for r in rows if r["series"] == s)
        if nos != list(range(1, PER_SERIES + 1)):
            problems.append(f"{s} 的集号不是 1..{PER_SERIES}：{nos}")

    if problems:
        raise SystemExit("seed 数据不合规：\n  - " + "\n  - ".join(problems))
    return rows


def seed(conn: sqlite3.Connection, rows: list[dict], write: bool) -> tuple[int, int]:
    """返回 (总行数, 本次插入或更新的行数)。"""
    before = conn.execute("SELECT count(*) AS n FROM episodes").fetchone()["n"]
    if write:
        conn.execute("BEGIN IMMEDIATE")
        try:
            for r in rows:
                conn.execute(
                    """INSERT INTO episodes(series, episode_no, title, air_date)
                       VALUES (?, ?, ?, ?)
                       ON CONFLICT(series, episode_no) DO UPDATE SET
                           title = excluded.title,
                           air_date = excluded.air_date""",
                    (r["series"], r["episode_no"], r.get("title"), r.get("air_date")),
                )
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise
    after = conn.execute("SELECT count(*) AS n FROM episodes").fetchone()["n"]
    return after, after - before


def has_unique_index(conn: sqlite3.Connection, table: str, columns: tuple[str, ...]) -> bool:
    """表级 UNIQUE(...) 在 SQLite 里生成的是 sqlite_autoindex_*（sql 列为 NULL），
    所以只能靠 PRAGMA index_list + index_info 判列，不能去 sqlite_master.sql 里找 'UNIQUE'。"""
    for idx in conn.execute(f"PRAGMA index_list({table})"):
        if not idx["unique"]:
            continue
        cols = tuple(r["name"] for r in conn.execute(f"PRAGMA index_info({idx['name']})"))
        if cols == columns:
            return True
    return False


def check(conn: sqlite3.Connection) -> bool:
    ok = True

    def assert_(cond: bool, msg: str) -> None:
        nonlocal ok
        ok = ok and cond
        print(f"  [{'OK  ' if cond else 'FAIL'}] {msg}")

    total = conn.execute("SELECT count(*) AS n FROM episodes").fetchone()["n"]
    assert_(total == 26, f"episodes 共 {total} 行（应为 26）")

    for s in SERIES:
        n = conn.execute("SELECT count(*) AS n FROM episodes WHERE series = ?", (s,)).fetchone()["n"]
        assert_(n == 13, f"{s} 13 行（实际 {n}）")

    dup = conn.execute(
        "SELECT count(*) AS n FROM (SELECT series, episode_no FROM episodes GROUP BY 1, 2 HAVING count(*) > 1)"
    ).fetchone()["n"]
    assert_(dup == 0, f"无重复 (series, episode_no)（重复 {dup} 组）")

    uniq = has_unique_index(conn, "episodes", ("series", "episode_no"))
    assert_(uniq, "(series, episode_no) 上有唯一索引（表级 UNIQUE 生成的是 sqlite_autoindex_*，"
                  "不能用 sqlite_master.sql 去匹配，只能查 PRAGMA index_list）")

    # 唯一约束真的拦得住（用 SAVEPOINT，不留痕）
    conn.execute("SAVEPOINT dup_probe")
    try:
        conn.execute("INSERT INTO episodes(series, episode_no, title) VALUES ('mygo', 1, '__dup__')")
        assert_(False, "重复插入未被拦住")
    except sqlite3.IntegrityError:
        assert_(True, "重复插入 (mygo, 1) 被唯一约束拒绝")
    finally:
        conn.execute("ROLLBACK TO dup_probe")
        conn.execute("RELEASE dup_probe")

    return ok


def main() -> int:
    ap = argparse.ArgumentParser(description="episodes 表初始化（P1-T04）")
    ap.add_argument("--db", help="库文件路径，默认 <仓库>/db/myave.db")
    ap.add_argument("--check", action="store_true", help="只校验，不写库")
    args = ap.parse_args()

    rows = load_seed()
    db_path = resolve_db_path(args.db)

    if args.check and not db_path.exists():
        print(f"[FAIL] 库不存在：{db_path}")
        return 1

    conn = connect(db_path)
    try:
        total, delta = seed(conn, rows, write=not args.check)
        print(f"库文件 : {db_path}")
        print(f"seed   : {len(rows)} 条  →  episodes 现在 {total} 行（本次变化 {delta:+d}）")
        print("校验：")
        ok = check(conn)
        return 0 if ok else 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
