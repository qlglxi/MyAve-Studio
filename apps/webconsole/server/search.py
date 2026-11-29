# -*- coding: utf-8 -*-
"""检索层：FTS5 主路径 + 中文短词降级 + 命中高亮。

与 db/search.py（命令行版）保持同一套语义，避免"网页搜到的和命令行搜到的不一样"：
  · ≥3 字符的词走 FTS5 trigram（快，但只认三字以上）；
  · 只要有一个词短于 3 字符，整体降级 LIKE 子串匹配 —— 中文两字词（「春日」）
    用 MATCH 会静默返回 0 条，这是踩过的坑，不允许再沉默失败；
  · 降级这件事必须通过 warning 字段告诉前端，不假装没事；
  · 命中总数有上限统计（默认 1000），只数到"够翻页"就停，避免 count(*) 把一次查询拖到 200ms 以上。
"""
from __future__ import annotations

import sqlite3
import time

MIN_FTS_LEN = 3
DEFAULT_LIMIT = 20
MAX_LIMIT = 100
COUNT_CAP = 1000

BASE_COLUMNS = """
    l.id, l.ext_id, l.start_ms, l.end_ms, l.mid_ms, l.duration_ms, l.shot,
    l.text, l.alt, l.kind, l.speaker, l.importance,
    e.series, e.episode_no, e.title AS episode_title,
    c.slug AS character_slug, c.name AS character_name, c.color AS character_color
"""
BASE_JOINS = """
    JOIN episodes e ON e.id = l.episode_id
    LEFT JOIN characters c ON c.id = l.character_id
"""


def split_terms(query: str) -> list[str]:
    raw = (query or "").replace("\u3000", " ").strip()
    terms = [t.strip().strip('"').strip("'") for t in raw.split()]
    return [t for t in terms if t]


def fts_expression(terms: list[str]) -> str:
    return " ".join('"' + t.replace('"', '""') + '"' for t in terms)


def like_pattern(term: str) -> str:
    esc = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{esc}%"


def find_spans(text: str, terms: list[str]) -> list[list[int]]:
    """返回命中区间 [[start, end], ...]，合并重叠。前端按区间切 <mark>。"""
    if not text:
        return []
    low = text.lower()
    spans: list[list[int]] = []
    for t in terms:
        tl = t.lower()
        if not tl:
            continue
        i = low.find(tl)
        while i >= 0:
            spans.append([i, i + len(tl)])
            i = low.find(tl, i + len(tl))
    if not spans:
        return []
    spans.sort()
    merged = [spans[0]]
    for s, e in spans[1:]:
        if s <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], e)
        else:
            merged.append([s, e])
    return merged


def _filters(series=None, episode_no=None, character=None) -> tuple[str, list]:
    sql, params = "", []
    if series:
        sql += " AND e.series = ?"
        params.append(series)
    if episode_no is not None:
        sql += " AND e.episode_no = ?"
        params.append(int(episode_no))
    if character:
        sql += " AND (c.slug = ? OR c.name = ?)"
        params += [character, character]
    return sql, params


def search(db, query: str, *, series=None, episode_no=None, character=None,
           limit: int = DEFAULT_LIMIT, offset: int = 0) -> dict:
    terms = split_terms(query)
    limit = max(1, min(int(limit), MAX_LIMIT))
    offset = max(0, int(offset))

    if not terms:
        return {"query": query, "mode": "empty", "total": 0, "total_capped": False,
                "elapsed_ms": 0.0, "warning": None, "items": []}

    warning = None
    short = [t for t in terms if len(t) < MIN_FTS_LEN]
    use_fts = not short
    if short:
        warning = (f"查询含 {len(short)} 个短于 {MIN_FTS_LEN} 字符的词"
                   f"（{'、'.join(short)}），FTS5 trigram 不支持 → 已降级子串匹配")

    filt_sql, filt_params = _filters(series, episode_no, character)
    started = time.perf_counter()
    rows: list[dict] = []
    total, total_capped = 0, False

    def bounded_count(count_sql: str, params: list) -> tuple[int, bool]:
        n = db.scalar(f"SELECT count(*) FROM ({count_sql} LIMIT {COUNT_CAP})", params) or 0
        return n, n >= COUNT_CAP

    if use_fts:
        expr = fts_expression(terms)
        try:
            total, total_capped = bounded_count(
                f"""SELECT 1 AS x FROM lines_fts
                    JOIN lines l ON l.id = lines_fts.rowid
                    {BASE_JOINS}
                    WHERE lines_fts MATCH ?{filt_sql}""",
                [expr, *filt_params],
            )
            rows = db.query(
                f"""SELECT {BASE_COLUMNS} FROM lines_fts
                    JOIN lines l ON l.id = lines_fts.rowid
                    {BASE_JOINS}
                    WHERE lines_fts MATCH ?{filt_sql}
                    ORDER BY e.series, e.episode_no, l.start_ms
                    LIMIT ? OFFSET ?""",
                [expr, *filt_params, limit, offset],
            )
        except sqlite3.OperationalError as exc:
            use_fts = False
            warning = f"FTS 查询失败已回退子串匹配：{exc}"
            rows, total, total_capped = [], 0, False

    if not use_fts:
        where = " AND ".join(
            ["(l.text LIKE ? ESCAPE '\\' OR IFNULL(l.alt,'') LIKE ? ESCAPE '\\')"] * len(terms)
        )
        like_params: list = []
        for t in terms:
            p = like_pattern(t)
            like_params += [p, p]
        total, total_capped = bounded_count(
            f"SELECT 1 AS x FROM lines l {BASE_JOINS} WHERE {where}{filt_sql}",
            [*like_params, *filt_params],
        )
        rows = db.query(
            f"""SELECT {BASE_COLUMNS} FROM lines l {BASE_JOINS}
                WHERE {where}{filt_sql}
                ORDER BY e.series, e.episode_no, l.start_ms
                LIMIT ? OFFSET ?""",
            [*like_params, *filt_params, limit, offset],
        )

    items = []
    for r in rows:
        r["spans"] = find_spans(r.get("text") or "", terms)
        r["alt_spans"] = find_spans(r.get("alt") or "", terms)
        items.append(r)

    return {
        "query": query,
        "mode": "fts" if use_fts else "like",
        "total": total,
        "total_capped": total_capped,
        "elapsed_ms": round((time.perf_counter() - started) * 1000, 2),
        "warning": warning,
        "items": items,
    }
