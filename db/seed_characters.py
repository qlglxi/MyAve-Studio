"""characters 表导入：10 名默认角色 + 角色卡字段（P1-T03）。

数据源：db/seed/characters.json（10 条，slug 与 mygo-avemujica-site 的角色 id 完全一致）
素材来源（全部落在这块盘上，脚本只读不写）：
    · mygo_members.json                          —— MyGO!!!!! 5 人（personality/moe_points/quotes/catchphrases/evaluation）
    · mygo-avemujica-site/_research/mujica.json  —— Ave Mujica 5 人（含 stage_name 舞台名）
    · mygo-avemujica-site/_research/mygo.json    —— 资料站数据，用来核对 10 个 slug 与主题色
    · xi-blog/assets/js/inner-data.js            —— 祥子、爱音的口癖与说话风格（里层彩蛋页人设）

幂等：靠 characters.slug 的 UNIQUE 约束做 upsert，重复跑不会多出重复行，
      created_at 由 INSERT 固定，updated_at 每次刷新。

用法：
    python db/seed_characters.py                     # 灌进 <仓库>/db/myave.db
    python db/seed_characters.py --db <路径>          # 指定库（验证请用临时库，别碰 myave.db）
    python db/seed_characters.py --check             # 只校验，不写库
    python db/seed_characters.py --db <临时库> --create   # 库还不存在时先建 schema 再灌（仅给临时库用）
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from migrate import apply_schema, connect, resolve_db_path  # noqa: E402

SEED = Path(__file__).resolve().parent / "seed" / "characters.json"
# 素材库：头像与立绘由主人出图后放在这里（avatar 列的相对路径就以它为根）
ASSET_DIR = Path(__file__).resolve().parent.parent / "apps" / "desktop" / "src" / "renderer" / "src" / "assets"

# 10 名默认角色，顺序即资料站的展示顺序（band 内 order）
EXPECTED: tuple[tuple[str, str, str], ...] = (
    ("tomori", "高松灯", "mygo"),
    ("anon", "千早爱音", "mygo"),
    ("rana", "要乐奈", "mygo"),
    ("soyo", "长崎爽世", "mygo"),
    ("taki", "椎名立希", "mygo"),
    ("sakiko", "丰川祥子", "avemujica"),
    ("mutsumi", "若叶睦", "avemujica"),
    ("umiri", "八幡海铃", "avemujica"),
    ("nyamu", "祐天寺若麦", "avemujica"),
    ("uika", "三角初华", "avemujica"),
)
EXPECTED_SLUGS = tuple(s for s, _n, _b in EXPECTED)
BANDS = ("mygo", "avemujica")
MIN_DIALOGUE = 2
TEMPERATURE = 0.8

# 口癖硬要求（P1-T03 step 3）
VOICE_REQUIRED: dict[str, tuple[str, ...]] = {
    "sakiko": ("わたくし", "ですわ"),
    "anon": ("じゃん",),
}


# --------------------------------------------------------------------------- #
# seed 数据装载与合规检查
# --------------------------------------------------------------------------- #
def load_seed() -> list[dict]:
    rows = json.loads(SEED.read_text(encoding="utf-8"))
    problems: list[str] = []

    if len(rows) != len(EXPECTED):
        problems.append(f"条数应为 {len(EXPECTED)}，实际 {len(rows)}")

    seen: set[str] = set()
    for r in rows:
        slug = r.get("slug")
        tag = slug or f"<第{rows.index(r) + 1}条>"
        if slug in seen:
            problems.append(f"{tag}: slug 重复")
        seen.add(slug)
        if slug not in EXPECTED_SLUGS:
            problems.append(f"{tag}: slug 不在资料站 10 人名单里")
        if r.get("band") not in BANDS:
            problems.append(f"{tag}: band 必须是 {' / '.join(BANDS)}")
        if not str(r.get("persona") or "").strip():
            problems.append(f"{tag}: persona 为空")
        if not str(r.get("greeting") or "").strip():
            problems.append(f"{tag}: greeting 为空")
        if r.get("temperature") != TEMPERATURE:
            problems.append(f"{tag}: temperature 应为 {TEMPERATURE}")
        for flag in ("is_default", "is_enabled"):
            if r.get(flag) != 1:
                problems.append(f"{tag}: {flag} 应为 1")

        # avatar：2026-11-19 主人出图后改成「要么空、要么指向素材库里真实存在的图」
        avatar = r.get("avatar")
        if avatar not in (None, ""):
            if not isinstance(avatar, str) or not avatar.startswith("characters/") or not avatar.endswith(".png"):
                problems.append(f"{tag}: avatar 必须是 characters/<slug>.png，实际 {avatar!r}")
            else:
                shot = ASSET_DIR / avatar
                if not shot.is_file():
                    problems.append(f"{tag}: avatar 指向的素材不存在（{shot}）")

        # example_dialogue 存 JSON 数组文本，至少 2 组 {user, assistant}
        raw = r.get("example_dialogue")
        if not isinstance(raw, str):
            problems.append(f"{tag}: example_dialogue 必须是 JSON 数组的文本")
            continue
        try:
            groups = json.loads(raw)
        except json.JSONDecodeError as exc:
            problems.append(f"{tag}: example_dialogue 不是合法 JSON：{exc}")
            continue
        if not isinstance(groups, list) or len(groups) < MIN_DIALOGUE:
            problems.append(f"{tag}: example_dialogue 至少 {MIN_DIALOGUE} 组，实际 {len(groups)}")
            continue
        for i, g in enumerate(groups, 1):
            if not isinstance(g, dict) or not str(g.get("user") or "").strip() \
                    or not str(g.get("assistant") or "").strip():
                problems.append(f"{tag}: 第{i}组对白缺 user/assistant")

        persona = str(r.get("persona") or "")
        for token in VOICE_REQUIRED.get(slug or "", ()):
            if token not in persona:
                problems.append(f"{tag}: persona 缺少口癖「{token}」")

    missing = [s for s in EXPECTED_SLUGS if s not in seen]
    if missing:
        problems.append(f"缺少角色：{missing}")

    if problems:
        raise SystemExit("seed 数据不合规：\n  - " + "\n  - ".join(problems))
    return rows


# --------------------------------------------------------------------------- #
# 落库
# --------------------------------------------------------------------------- #
def has_table(conn: sqlite3.Connection, table: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (table,)
    ).fetchone()
    return row is not None


def seed(conn: sqlite3.Connection, rows: list[dict], write: bool) -> tuple[int, int]:
    """返回 (总行数, 本次新增的行数)。"""
    before = conn.execute("SELECT count(*) AS n FROM characters").fetchone()["n"]
    if write:
        conn.execute("BEGIN IMMEDIATE")
        try:
            for r in rows:
                conn.execute(
                    """INSERT INTO characters(
                           slug, name, name_en, band, color, avatar, persona, greeting,
                           example_dialogue, temperature, is_default, is_enabled,
                           created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
                       ON CONFLICT(slug) DO UPDATE SET
                           name             = excluded.name,
                           name_en          = excluded.name_en,
                           band             = excluded.band,
                           color            = excluded.color,
                           avatar           = excluded.avatar,
                           persona          = excluded.persona,
                           greeting         = excluded.greeting,
                           example_dialogue = excluded.example_dialogue,
                           temperature      = excluded.temperature,
                           is_default       = excluded.is_default,
                           is_enabled       = excluded.is_enabled,
                           updated_at       = datetime('now')""",
                    (
                        r["slug"], r["name"], r.get("name_en"), r["band"], r.get("color"),
                        r.get("avatar"),
                        r["persona"], r.get("greeting"), r["example_dialogue"],
                        r["temperature"], r["is_default"], r["is_enabled"],
                    ),
                )
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise
    after = conn.execute("SELECT count(*) AS n FROM characters").fetchone()["n"]
    return after, after - before


# --------------------------------------------------------------------------- #
# 校验
# --------------------------------------------------------------------------- #
def check(conn: sqlite3.Connection) -> bool:
    ok = True

    def assert_(cond: bool, msg: str) -> None:
        nonlocal ok
        ok = ok and cond
        print(f"  [{'OK  ' if cond else 'FAIL'}] {msg}")

    total = conn.execute("SELECT count(*) AS n FROM characters").fetchone()["n"]
    assert_(total == len(EXPECTED), f"characters 共 {total} 行（应为 {len(EXPECTED)}）")

    uniq = conn.execute(
        "SELECT count(DISTINCT slug) AS n FROM characters"
    ).fetchone()["n"]
    assert_(uniq == len(EXPECTED), f"不同 slug 共 {uniq} 个（应为 {len(EXPECTED)}）")

    slugs = tuple(r["slug"] for r in conn.execute(
        "SELECT slug FROM characters ORDER BY id"))
    assert_(slugs == EXPECTED_SLUGS, f"slug 顺序与资料站名单一致：{list(slugs)}")

    empty = conn.execute(
        "SELECT count(*) AS n FROM characters WHERE persona IS NULL OR trim(persona) = ''"
    ).fetchone()["n"]
    assert_(empty == 0, f"空 persona 的行数 = {empty}")

    nogreet = conn.execute(
        "SELECT count(*) AS n FROM characters WHERE greeting IS NULL OR trim(greeting) = ''"
    ).fetchone()["n"]
    assert_(nogreet == 0, f"缺 greeting 的行数 = {nogreet}")

    notnull_avatar = conn.execute(
        "SELECT count(*) AS n FROM characters WHERE avatar IS NULL"
    ).fetchone()["n"]
    assert_(notnull_avatar == 0, f"avatar 为空的行数 = {notnull_avatar}（十张头像已注入素材库，不该再有空的）")

    bad_temp = conn.execute(
        "SELECT count(*) AS n FROM characters WHERE temperature <> ?", (TEMPERATURE,)
    ).fetchone()["n"]
    assert_(bad_temp == 0, f"temperature ≠ {TEMPERATURE} 的行数 = {bad_temp}")

    bad_flag = conn.execute(
        "SELECT count(*) AS n FROM characters WHERE is_default <> 1 OR is_enabled <> 1"
    ).fetchone()["n"]
    assert_(bad_flag == 0, f"is_default / is_enabled 不为 1 的行数 = {bad_flag}")

    bad_band = conn.execute(
        "SELECT count(*) AS n FROM characters WHERE band NOT IN ('mygo', 'avemujica')"
    ).fetchone()["n"]
    assert_(bad_band == 0, f"band 取值越界的行数 = {bad_band}")

    # example_dialogue：解析出来的组数 ≥ 2
    too_few: list[str] = []
    for r in conn.execute("SELECT slug, example_dialogue FROM characters"):
        try:
            groups = json.loads(r["example_dialogue"] or "")
        except json.JSONDecodeError:
            too_few.append(f"{r['slug']}(JSON 坏了)")
            continue
        if not isinstance(groups, list) or len(groups) < MIN_DIALOGUE:
            too_few.append(f"{r['slug']}({len(groups) if isinstance(groups, list) else '?'} 组)")
    assert_(not too_few, f"每人对白组数 ≥ {MIN_DIALOGUE}：{'全部通过' if not too_few else too_few}")

    # 口癖硬要求
    for slug, tokens in VOICE_REQUIRED.items():
        row = conn.execute("SELECT persona FROM characters WHERE slug = ?", (slug,)).fetchone()
        text = row["persona"] if row else ""
        for token in tokens:
            assert_(token in text, f"{slug} 的 persona 含「{token}」")

    # 幂等复跑：同一份 seed 再 upsert 一遍，行数与 id 都不该变（SAVEPOINT，不留痕）
    before_ids = [r["id"] for r in conn.execute("SELECT id FROM characters ORDER BY id")]
    conn.execute("SAVEPOINT idem")
    try:
        rows = load_seed()
        for r in rows:
            conn.execute(
                """INSERT INTO characters(slug, name, name_en, band, color, persona, greeting,
                                           example_dialogue, temperature, is_default, is_enabled)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(slug) DO UPDATE SET persona = excluded.persona""",
                (r["slug"], r["name"], r.get("name_en"), r["band"], r.get("color"),
                 r["persona"], r.get("greeting"), r["example_dialogue"],
                 r["temperature"], r["is_default"], r["is_enabled"]),
            )
        after_ids = [r["id"] for r in conn.execute("SELECT id FROM characters ORDER BY id")]
        assert_(after_ids == before_ids, f"再 upsert 一遍后主键不变（{len(after_ids)} 行，未新增）")
    finally:
        conn.execute("ROLLBACK TO idem")
        conn.execute("RELEASE idem")

    return ok


# --------------------------------------------------------------------------- #
# CLI
# --------------------------------------------------------------------------- #
def main() -> int:
    ap = argparse.ArgumentParser(description="characters 表导入（P1-T03）")
    ap.add_argument("--db", help="库文件路径，默认 <仓库>/db/myave.db")
    ap.add_argument("--check", action="store_true", help="只校验，不写库")
    ap.add_argument("--create", action="store_true",
                    help="库里还没有 characters 表时先按 schema.sql 建表（只给临时库用）")
    args = ap.parse_args()

    rows = load_seed()
    db_path = resolve_db_path(args.db)

    conn = connect(db_path)
    try:
        if not has_table(conn, "characters"):
            if args.create or not db_path.exists():
                apply_schema(conn)
                print(f"schema : 已按 schema.sql 建表（{db_path.name} 是新建的库）")
            else:
                print(f"[FAIL] {db_path} 里没有 characters 表，先跑 db/migrate.py")
                return 1

        total, delta = seed(conn, rows, write=not args.check)
        print(f"库文件 : {db_path}")
        print(f"seed   : {len(rows)} 条  →  characters 现在 {total} 行（本次变化 {delta:+d}）")
        print("校验：")
        ok = check(conn)
        return 0 if ok else 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())
