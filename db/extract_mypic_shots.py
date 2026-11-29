"""按 MyPicDB 的帧号（mid_ms）从本地视频抽画面（P3-T03 的素材侧，全量重建版）。

每集视频：mygo/videos/MyGO/S01E01.mkv、mygo/videos/AveMujica/S02E01.mkv
每条台词：ffmpeg -ss <mid_ms/1000> -i <视频> -frames:v 1 -vf scale=640:-2 -q:v 4 <shot 路径>
8 路并行；已存在的图默认跳过（断点续跑）。

用法：
    python db/extract_mypic_shots.py --limit 20          # 先抽 20 张试手
    python db/extract_mypic_shots.py --workers 6         # 全量
"""
import argparse, sqlite3, subprocess, sys, os
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

FFMPEG = r"D:\916\mygo\libs\imageio_ffmpeg\binaries\ffmpeg-win-x86_64-v7.1.exe"
VIDEO_DIRS = {"mygo": "MyGO", "avemujica": "AveMujica"}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=str(Path(__file__).resolve().parent / "myave.db"))
    ap.add_argument("--out-root", default=r"D:\916\mygo\out")
    ap.add_argument("--video-root", default=r"D:\916\mygo\videos")
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--limit", type=int, default=0, help="只抽前 N 张（试手用）")
    ap.add_argument("--force", action="store_true", help="已存在的也重抽")
    args = ap.parse_args()

    db = sqlite3.connect(args.db)
    rows = db.execute("""
        select l.id, l.mid_ms, l.shot, e.series, e.episode_no
          from lines l join episodes e on e.id = l.episode_id
         order by e.series, e.episode_no, l.start_ms, l.id
    """).fetchall()
    if args.limit:
        rows = rows[: args.limit]

    tasks = []
    for line_id, mid_ms, shot, series, episode_no in rows:
        if not shot or mid_ms is None:
            continue
        code = f"S{1 if series == 'mygo' else 2:02d}E{episode_no:02d}"
        video = Path(args.video_root) / VIDEO_DIRS[series] / f"{code}.mkv"
        if not video.exists():
            print("缺视频：", video)
            continue
        out = Path(args.out_root) / shot
        tasks.append((line_id, video, mid_ms / 1000.0, out))

    print(f"待抽 {len(tasks)} 张，并行 {args.workers}")

    ok = failed = skipped = 0
    lock_fail = []

    def one(task):
        line_id, video, seconds, out = task
        if out.exists() and out.stat().st_size > 1000 and not args.force:
            return "skip", None
        out.parent.mkdir(parents=True, exist_ok=True)
        cmd = [FFMPEG, "-hide_banner", "-loglevel", "error", "-ss", f"{seconds:.3f}",
               "-i", str(video), "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "4", "-y", str(out)]
        result = subprocess.run(cmd, capture_output=True)
        if result.returncode != 0 or not out.exists() or out.stat().st_size == 0:
            return "fail", (line_id, str(out), result.stderr.decode("utf-8", "replace")[-200:])
        return "ok", None

    done = 0
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(one, t) for t in tasks]
        for future in as_completed(futures):
            status, info = future.result()
            done += 1
            if status == "ok":
                ok += 1
            elif status == "skip":
                skipped += 1
            else:
                failed += 1
                if info:
                    lock_fail.append(info)
            if done % 200 == 0:
                print(f"  进度 {done}/{len(tasks)}  ok={ok} skip={skipped} fail={failed}", flush=True)

    print(f"完成：ok={ok} skipped={skipped} failed={failed}")
    for item in lock_fail[:5]:
        print("  失败样例：", item)
    return 0


if __name__ == "__main__":
    sys.exit(main())