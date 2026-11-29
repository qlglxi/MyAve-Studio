# -*- coding: utf-8 -*-
"""业务路由层：把 HTTP 请求翻译成一次或多次数据访问，只回 JSON。

约定：
  · 路由只认 path 与 query，不认 SQL；所有条件都以参数绑定下传；
  · 读接口全部无副作用，写接口只有两个（收藏、笔记），且都落在 settings 键值表；
  · 不新增数据表 —— 已提交的数据库设计文档定稿 6 张表，收藏/笔记按
    settings.key = 'fav.line.<id>' / 'note.line.<id>' 存放，符合"settings 服务全部模块"的原设计。
"""
from __future__ import annotations

import datetime as _dt
import json

from search import search as do_search

SERIES_LABEL = {"mygo": "It's MyGO!!!!!", "avemujica": "Ave Mujica"}


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _now() -> str:
    return _dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")


# --------------------------------------------------------------------------- #
# 元数据
# --------------------------------------------------------------------------- #
def health(db, ctx) -> dict:
    from db import db_summary
    return {
        "ok": True,
        "service": "myave-webconsole",
        "version": ctx["version"],
        "time": _now(),
        "database": db_summary(db),
        "shots_dir": {"path": str(ctx["shots_dir"]), "exists": ctx["shots_dir"].exists()},
    }


def meta(db, ctx) -> dict:
    episodes = db.query(
        """SELECT e.id, e.series, e.episode_no, e.title, e.air_date,
                  (SELECT count(*) FROM lines l WHERE l.episode_id = e.id) AS line_count
           FROM episodes e ORDER BY e.series, e.episode_no"""
    )
    characters = db.query(
        """SELECT c.id, c.slug, c.name, c.name_en, c.band, c.color,
                  (SELECT count(*) FROM lines l WHERE l.character_id = c.id) AS line_count
           FROM characters c ORDER BY c.id"""
    )
    for e in episodes:
        e["series_label"] = SERIES_LABEL.get(e["series"], e["series"])
    return {
        "series": [
            {"key": "mygo", "label": SERIES_LABEL["mygo"],
             "episodes": [e for e in episodes if e["series"] == "mygo"]},
            {"key": "avemujica", "label": SERIES_LABEL["avemujica"],
             "episodes": [e for e in episodes if e["series"] == "avemujica"]},
        ],
        "episodes": episodes,
        "characters": characters,
    }


def stats(db, ctx) -> dict:
    totals = {
        "lines": db.scalar("SELECT count(*) FROM lines"),
        "episodes": db.scalar("SELECT count(*) FROM episodes"),
        "characters": db.scalar("SELECT count(*) FROM characters"),
        "shots": db.scalar("SELECT count(*) FROM lines WHERE shot IS NOT NULL AND shot <> ''"),
        "analyzed": db.scalar("SELECT count(*) FROM lines WHERE analysis IS NOT NULL"),
        "labeled": db.scalar("SELECT count(*) FROM lines WHERE character_id IS NOT NULL"),
        "sessions": db.scalar("SELECT count(*) FROM sessions"),
        "messages": db.scalar("SELECT count(*) FROM messages"),
        "favorites": db.scalar("SELECT count(*) FROM settings WHERE key LIKE 'fav.line.%'"),
    }
    by_series = db.query(
        """SELECT e.series, count(l.id) AS lines, count(DISTINCT e.id) AS episodes
           FROM episodes e LEFT JOIN lines l ON l.episode_id = e.id
           GROUP BY e.series ORDER BY e.series"""
    )
    for r in by_series:
        r["label"] = SERIES_LABEL.get(r["series"], r["series"])
    per_episode = db.query(
        """SELECT e.series, e.episode_no, e.title, count(l.id) AS lines,
                  IFNULL(AVG(l.duration_ms), 0) AS avg_duration_ms
           FROM episodes e LEFT JOIN lines l ON l.episode_id = e.id
           GROUP BY e.id ORDER BY e.series, e.episode_no"""
    )
    per_character = db.query(
        """SELECT c.slug, c.name, c.band, c.color, count(l.id) AS lines
           FROM characters c LEFT JOIN lines l ON l.character_id = c.id
           GROUP BY c.id HAVING lines > 0 ORDER BY lines DESC"""
    )
    kind_mix = db.query(
        """SELECT kind, count(*) AS n FROM lines GROUP BY kind ORDER BY n DESC"""
    )
    return {
        "totals": totals,
        "by_series": by_series,
        "per_episode": per_episode,
        "per_character": per_character,
        "kind_mix": kind_mix,
    }


# --------------------------------------------------------------------------- #
# 台词
# --------------------------------------------------------------------------- #
def lines(db, ctx) -> dict:
    q = ctx["query"]
    series = q.get("series") or None
    if series in ("", "all"):
        series = None
    episode = q.get("episode") or None
    episode = int(episode) if episode not in (None, "", "all") else None
    character = q.get("character") or None
    if character in ("", "all"):
        character = None
    limit = int(q.get("limit") or 20)
    offset = int(q.get("offset") or 0)

    keyword = (q.get("q") or "").strip()
    if keyword:
        return do_search(db, keyword, series=series, episode_no=episode,
                         character=character, limit=limit, offset=offset)

    filt, params = "", []
    if series:
        filt += " AND e.series = ?"
        params.append(series)
    if episode is not None:
        filt += " AND e.episode_no = ?"
        params.append(episode)
    if character:
        filt += " AND (c.slug = ? OR c.name = ?)"
        params += [character, character]

    from search import BASE_COLUMNS, BASE_JOINS
    total = db.scalar(f"SELECT count(*) FROM lines l {BASE_JOINS} WHERE 1=1{filt}", params) or 0
    items = db.query(
        f"""SELECT {BASE_COLUMNS} FROM lines l {BASE_JOINS}
            WHERE 1=1{filt} ORDER BY e.series, e.episode_no, l.start_ms
            LIMIT ? OFFSET ?""",
        [*params, limit, offset],
    )
    return {"query": "", "mode": "browse", "total": total, "total_capped": False,
            "elapsed_ms": 0.0, "warning": None, "items": items}


def line_detail(db, ctx, line_id: int) -> dict:
    from search import BASE_COLUMNS, BASE_JOINS
    row = db.one(
        f"""SELECT {BASE_COLUMNS}, l.analysis, l.source, l.style
            FROM lines l {BASE_JOINS} WHERE l.id = ?""",
        [line_id],
    )
    if not row:
        raise ApiError(404, f"台词不存在：{line_id}")
    prev_row = db.one(
        """SELECT id, text, start_ms FROM lines
           WHERE episode_id = ? AND start_ms < ? ORDER BY start_ms DESC LIMIT 1""",
        [db.scalar("SELECT episode_id FROM lines WHERE id = ?", [line_id]), row["start_ms"]],
    )
    next_row = db.one(
        """SELECT id, text, start_ms FROM lines
           WHERE episode_id = ? AND start_ms > ? ORDER BY start_ms ASC LIMIT 1""",
        [db.scalar("SELECT episode_id FROM lines WHERE id = ?", [line_id]), row["start_ms"]],
    )
    row["prev"] = prev_row
    row["next"] = next_row
    row["favorited"] = db.scalar("SELECT 1 FROM settings WHERE key = ?", [f"fav.line.{line_id}"]) is not None
    note = db.one("SELECT value, updated_at FROM settings WHERE key = ?", [f"note.line.{line_id}"])
    row["note"] = note["value"] if note else ""
    row["note_updated_at"] = note["updated_at"] if note else None
    return row


# --------------------------------------------------------------------------- #
# 剧集 / 角色
# --------------------------------------------------------------------------- #
def episodes(db, ctx, series: str | None) -> list[dict]:
    sql = """SELECT e.id, e.series, e.episode_no, e.title, e.air_date,
                    (SELECT count(*) FROM lines l WHERE l.episode_id = e.id) AS line_count
             FROM episodes e"""
    params: list = []
    if series:
        sql += " WHERE e.series = ?"
        params.append(series)
    sql += " ORDER BY e.series, e.episode_no"
    rows = db.query(sql, params)
    for r in rows:
        r["series_label"] = SERIES_LABEL.get(r["series"], r["series"])
    return rows


def characters(db, ctx) -> list[dict]:
    rows = db.query(
        """SELECT c.id, c.slug, c.name, c.name_en, c.band, c.color, c.avatar,
                  c.greeting, length(IFNULL(c.persona,'')) AS persona_len,
                  (SELECT count(*) FROM lines l WHERE l.character_id = c.id) AS line_count,
                  (SELECT count(DISTINCT l.episode_id) FROM lines l WHERE l.character_id = c.id) AS episode_count
           FROM characters c ORDER BY c.id"""
    )
    return rows


def character_detail(db, ctx, slug: str) -> dict:
    row = db.one(
        """SELECT id, slug, name, name_en, band, color, avatar, greeting, persona
           FROM characters WHERE slug = ? OR name = ?""",
        [slug, slug],
    )
    if not row:
        raise ApiError(404, f"角色不存在：{slug}")
    row["line_count"] = db.scalar("SELECT count(*) FROM lines WHERE character_id = ?", [row["id"]])
    row["episode_stats"] = db.query(
        """SELECT e.series, e.episode_no, e.title, count(l.id) AS lines
           FROM lines l JOIN episodes e ON e.id = l.episode_id
           WHERE l.character_id = ? GROUP BY e.id ORDER BY e.series, e.episode_no""",
        [row["id"]],
    )
    row["top_lines"] = db.query(
        """SELECT l.id, l.text, l.start_ms, e.series, e.episode_no
           FROM lines l JOIN episodes e ON e.id = l.episode_id
           WHERE l.character_id = ? AND length(l.text) >= 12
           ORDER BY length(l.text) DESC LIMIT 8""",
        [row["id"]],
    )
    return row


# --------------------------------------------------------------------------- #
# 会话（AI 聊天数据线，只读展示）
# --------------------------------------------------------------------------- #
def sessions(db, ctx) -> list[dict]:
    return db.query(
        """SELECT s.id, s.title, s.temperature, s.created_at, s.updated_at,
                  c.name AS character_name, c.slug AS character_slug, c.color,
                  (SELECT count(*) FROM messages m WHERE m.session_id = s.id) AS message_count
           FROM sessions s JOIN characters c ON c.id = s.character_id
           ORDER BY s.updated_at DESC"""
    )


# --------------------------------------------------------------------------- #
# 收藏 / 笔记（写接口，落 settings 键值表）
# --------------------------------------------------------------------------- #
def favorites(db, ctx) -> list[dict]:
    rows = db.query(
        """SELECT s.key, s.value, s.updated_at FROM settings s
           WHERE s.key LIKE 'fav.line.%' ORDER BY s.updated_at DESC"""
    )
    out = []
    for r in rows:
        line_id = int(r["key"].split(".")[-1])
        info = db.one(
            """SELECT l.id, l.text, l.start_ms, e.series, e.episode_no, e.title,
                      c.name AS character_name, c.color, l.shot
               FROM lines l JOIN episodes e ON e.id = l.episode_id
               LEFT JOIN characters c ON c.id = l.character_id WHERE l.id = ?""",
            [line_id],
        )
        if info:
            info["favorited_at"] = r["updated_at"]
            out.append(info)
    return out


def favorite_toggle(db, ctx, line_id: int, body: dict) -> dict:
    if not db.scalar("SELECT 1 FROM lines WHERE id = ?", [line_id]):
        raise ApiError(404, f"台词不存在：{line_id}")
    key = f"fav.line.{line_id}"
    exists = db.scalar("SELECT 1 FROM settings WHERE key = ?", [key]) is not None
    want = body.get("on")
    on = (not exists) if want is None else bool(want)
    if on and not exists:
        db.execute("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)",
                   [key, "1", _now()])
    elif not on and exists:
        db.execute("DELETE FROM settings WHERE key = ?", [key])
    return {"line_id": line_id, "favorited": on}


def note_write(db, ctx, line_id: int, body: dict) -> dict:
    if not db.scalar("SELECT 1 FROM lines WHERE id = ?", [line_id]):
        raise ApiError(404, f"台词不存在：{line_id}")
    content = (body.get("content") or "").strip()
    if len(content) > 2000:
        raise ApiError(400, "笔记过长（上限 2000 字）")
    key = f"note.line.{line_id}"
    if not content:
        db.execute("DELETE FROM settings WHERE key = ?", [key])
    else:
        db.execute(
            """INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at""",
            [key, content, _now()],
        )
    return {"line_id": line_id, "content": content}


# --------------------------------------------------------------------------- #
# 路由表
# --------------------------------------------------------------------------- #
def dispatch(db, method: str, path: str, query: dict, body: dict, ctx: dict):
    parts = [p for p in path.strip("/").split("/") if p]
    if not parts or parts[0] != "api":
        raise ApiError(404, f"未知路径：{path}")
    parts = parts[1:]

    if method == "GET":
        if parts == ["health"]:
            return health(db, ctx)
        if parts == ["meta"]:
            return meta(db, ctx)
        if parts == ["stats"]:
            return stats(db, ctx)
        if parts == ["lines"]:
            return lines(db, ctx)
        if len(parts) == 2 and parts[0] == "lines":
            return line_detail(db, ctx, int(parts[1]))
        if parts == ["episodes"]:
            return episodes(db, ctx, query.get("series") or None)
        if parts == ["characters"]:
            return characters(db, ctx)
        if len(parts) == 2 and parts[0] == "characters":
            return character_detail(db, ctx, parts[1])
        if parts == ["sessions"]:
            return sessions(db, ctx)
        if parts == ["favorites"]:
            return favorites(db, ctx)

    if method == "POST" and len(parts) == 2 and parts[0] == "lines" and parts[1].isdigit():
        return favorite_toggle(db, ctx, int(parts[1]), body)

    if method == "PUT" and len(parts) == 2 and parts[0] == "notes" and parts[1].isdigit():
        return note_write(db, ctx, int(parts[1]), body)

    raise ApiError(404, f"未知路径：{method} {path}")
