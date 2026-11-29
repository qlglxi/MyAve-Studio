import argparse
import json
import os
from contextlib import closing
from pathlib import Path
import sqlite3
import subprocess
import sys

ROOT = Path(__file__).resolve().parent
APP = ROOT / "app"
SEED = APP / "resources" / "db"
CATALOG = ROOT / "catalog"

EPISODE_FIELDS = ("series", "episode_no", "title", "air_date")
CHARACTER_FIELDS = (
    "slug", "name", "name_en", "band", "color", "avatar", "persona", "greeting",
    "example_dialogue", "temperature", "is_default", "is_enabled",
)


def seed_table(db, directory, table, fields):
    rows = json.loads((directory / "seed" / (table + ".json")).read_text(encoding="utf-8"))
    columns = ", ".join(fields)
    values = ", ".join("?" for _ in fields)
    db.executemany(
        f"INSERT INTO {table} ({columns}) VALUES ({values}) ON CONFLICT DO NOTHING",
        [tuple(row.get(field) for field in fields) for row in rows],
    )


def prepare_database(database, seed=SEED, catalog=CATALOG):
    database.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(database, uri=True, timeout=15)) as db:
        db.execute("PRAGMA foreign_keys = ON")
        db.executescript((seed / "schema.sql").read_text(encoding="utf-8"))
        with db:
            db.execute("INSERT OR IGNORE INTO schema_version(version, note) VALUES (1, 'MyAve Studio')")
            seed_table(db, seed, "episodes", EPISODE_FIELDS)
            seed_table(db, seed, "characters", CHARACTER_FIELDS)
        bundled = catalog / "myave-catalog.db"
        if not bundled.is_file():
            return
        db.execute("ATTACH DATABASE ? AS catalog", (bundled.as_uri() + "?mode=ro",))
        with db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM settings WHERE key = 'release.catalog.v1'").fetchone():
                return
            db.execute("""
                INSERT INTO lines(ext_id, episode_id, character_id, start_ms, end_ms,
                                  mid_ms, duration_ms, text, alt, speaker, style, kind,
                                  shot, importance, source)
                SELECT src.ext_id, dst.id, c.id, src.start_ms, src.end_ms, src.mid_ms,
                       src.duration_ms, src.text, src.alt, src.speaker, src.style,
                       src.kind, src.shot, src.importance, src.source
                FROM catalog.lines src
                JOIN catalog.episodes e ON e.id = src.episode_id
                LEFT JOIN catalog.characters original ON original.id = src.character_id
                JOIN episodes dst ON dst.series = e.series AND dst.episode_no = e.episode_no
                LEFT JOIN characters c ON c.slug = original.slug
                WHERE src.ext_id IS NOT NULL AND NOT EXISTS (
                    SELECT 1 FROM lines existing WHERE existing.ext_id = src.ext_id
                )
            """)
            db.execute("INSERT INTO settings(key, value) VALUES ('release.catalog.v1', '1')")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("desktop", "web", "prepare"))
    parser.add_argument("--state", type=Path, default=ROOT / "data")
    parser.add_argument("--port", type=int, default=7788)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    state = args.state.resolve()
    database = state / "myave.db"
    prepare_database(database)
    if args.mode == "prepare":
        return 0
    env = dict(os.environ, PYTHONUTF8="1", MYAVE_DB=str(database))
    if (CATALOG / "shots").is_dir():
        env["MYAVE_SHOTS_DIR"] = str(CATALOG)
    if args.mode == "desktop":
        env.pop("ELECTRON_RUN_AS_NODE", None)
        subprocess.Popen([str(APP / "MyAve Studio.exe")], cwd=APP, env=env)
        return 0
    command = [
        sys.executable, "-B", str(ROOT / "web-console" / "server" / "app.py"),
        "--db", str(database), "--shots", str(CATALOG / "shots"),
        "--host", "127.0.0.1", "--port", str(args.port),
    ]
    if not args.no_browser:
        command.append("--open")
    return subprocess.call(command, env=env)


if __name__ == "__main__":
    raise SystemExit(main())
