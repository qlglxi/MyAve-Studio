"""用 MyPicDB 全量重建台词库（9320 条，S1 4563 / S2 4757）。

和 import_mypic.py 的区别：那个是"只改文本"的补丁；这个按 ext_id 同步台词和时间轴 ——
分句更细（数据集按字幕事件切，不合并），每条带精确帧号，画面按帧号重新抽。

数据源：https://github.com/Its-MyPic/Its-MyPicDB （data.json）
- 帧号 → 毫秒：frame / 23.976 * 1000（本地两个视频都是 23.98fps）
- 文本：繁中 → 简中（zhconv）
- 说话人：数据集没有（character 是"画面里有谁"的位掩码），只在新增时留空
- shot：按 mid_ms 生成确定的相对路径，再由 extract_mypic_shots.py 真抽图

用法：
    python db/rebuild_from_mypic.py --data <data.json>            # 只看统计
    python db/rebuild_from_mypic.py --data <data.json> --apply    # 同步已有台词并添加新台词，保留标注和其他来源的数据
"""
import argparse, json, sqlite3, sys
from collections import Counter
from pathlib import Path

FPS = 23.976
SEASON_OF_SERIES = {"mygo": 1, "avemujica": 2}


def sync_lines(db, rows):
    """原行原位更新，收藏和笔记依赖的 id 及人工编辑字段继续有效。"""
    if len({row["ext_id"] for row in rows}) != len(rows):
        raise ValueError("输入含重复的外部台词编号")
    db.execute("BEGIN IMMEDIATE")
    try:
        db.executemany(
            """UPDATE lines SET (episode_id, start_ms, end_ms, mid_ms, duration_ms, text, shot) =
                      (:episode_id, :start_ms, :end_ms, :mid_ms, :duration_ms, :text, :shot)
               WHERE ext_id = :ext_id AND
                 (episode_id, start_ms, end_ms, mid_ms, duration_ms, text, shot) IS NOT
                 (:episode_id, :start_ms, :end_ms, :mid_ms, :duration_ms, :text, :shot)""",
            rows,
        )
        db.executemany(
            """INSERT INTO lines(ext_id, episode_id, start_ms, end_ms, mid_ms,
                                 duration_ms, text, style, kind, shot, source)
               SELECT :ext_id, :episode_id, :start_ms, :end_ms, :mid_ms,
                      :duration_ms, :text, :style, :kind, :shot, :source
               WHERE NOT EXISTS (SELECT 1 FROM lines WHERE ext_id = :ext_id)""",
            rows,
        )
        db.commit()
    except Exception:
        db.rollback()
        raise


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--db", default=str(Path(__file__).resolve().parent / "myave.db"))
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args()

    from zhconv import convert

    data = json.load(open(args.data, encoding="utf-8"))
    data.sort(key=lambda x: (x["season"], x["episode"], x["frame_start"]))

    db = sqlite3.connect(args.db)
    db.execute("PRAGMA foreign_keys = ON")
    # (season_no, episode_no) -> (episode_id, 代码 S01E01)
    episodes = {}
    for eid, series, episode_no in db.execute("select id, series, episode_no from episodes"):
        season_no = SEASON_OF_SERIES.get(series)
        if season_no is None:
            continue
        code = f"S{season_no:02d}E{episode_no:02d}"
        episodes[(season_no, episode_no)] = (eid, code)

    missing = sorted({(int(x["season"]), int(x["episode"])) for x in data} - set(episodes))
    if missing:
        print("数据集里有库里没有的集：", missing)
        return 2

    rows = []
    per_episode_index = Counter()
    for item in data:
        season, ep = int(item["season"]), int(item["episode"])
        episode_id, code = episodes[(season, ep)]
        mid = int(round(item["frame_prefer"] / FPS * 1000))
        start = int(round(item["frame_start"] / FPS * 1000))
        end = int(round(item["frame_end"] / FPS * 1000))
        idx = per_episode_index[(season, ep)]
        per_episode_index[(season, ep)] += 1
        text = convert(str(item["text"]).strip(), "zh-cn")
        if not text:
            continue
        rows.append({
            "ext_id": f"mypic-{season}-{ep}-{item['segment_id']}",
            "episode_id": episode_id,
            "start_ms": start,
            "end_ms": end,
            "mid_ms": mid,
            "duration_ms": max(0, end - start),
            "text": text,
            "alt": None,
            "speaker": None,
            "style": "mypic",
            "kind": "dialog",
            "shot": f"shots\\{code}\\{code}-{mid:08d}-{idx:03d}.jpg",
            "source": "Its-MyPicDB",
        })

    print(f"数据集 {len(data)} 条 → 可入库 {len(rows)} 条")
    by_episode = Counter(r["episode_id"] for r in rows)
    for key in sorted(episodes):
        eid, code = episodes[key]
        print(f"  {code}: {by_episode.get(eid, 0)}")

    if not args.apply:
        print("（没写库；加 --apply 才重建）")
        return 0

    sync_lines(db, rows)
    print("已同步，lines =", db.execute("select count(*) from lines").fetchone()[0])
    print("FTS =", db.execute("select count(*) from lines_fts").fetchone()[0])
    return 0


if __name__ == "__main__":
    sys.exit(main())