# -*- coding: utf-8 -*-
"""MyAve Studio · Web 控制台后端入口。

只用 Python 3 标准库（http.server + sqlite3），不装任何第三方包 —— 学校机房与
exFAT 移动盘上 pip 经常装不上，交付物必须"解压即跑"。

启动：
    python server/app.py                 # http://127.0.0.1:7788
    python server/app.py --port 8080 --db ..\\..\\db\\myave.db
    python server/app.py --open          # 起来后自动开浏览器
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import socket
import sys
import time
import traceback
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from api import ApiError, dispatch            # noqa: E402
from db import Database, resolve_db_path, resolve_shots_dir  # noqa: E402

VERSION = "1.0.0"
WEB_ROOT = HERE.parent / "web"
API_PREFIX = "/api/"

STATE: dict = {}


class Handler(BaseHTTPRequestHandler):
    server_version = f"MyAveWebConsole/{VERSION}"
    protocol_version = "HTTP/1.1"

    # ---------------- 基础设施 ----------------
    def log_message(self, fmt: str, *args) -> None:  # 接管默认日志，加毫秒与状态
        pass

    def _send(self, status: int, body: bytes, content_type: str, extra: dict | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store" if content_type.startswith("application/json")
                         else "public, max-age=3600")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, obj, status: int = 200) -> None:
        body = json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8")

    def _error(self, status: int, message: str) -> None:
        self._json({"ok": False, "error": message, "status": status}, status)

    # ---------------- 分发 ----------------
    def do_GET(self) -> None:
        self._handle("GET")

    def do_HEAD(self) -> None:
        self._handle("GET")

    def do_POST(self) -> None:
        self._handle("POST")

    def do_PUT(self) -> None:
        self._handle("PUT")

    def do_DELETE(self) -> None:
        self._handle("DELETE")

    def _handle(self, method: str) -> None:
        started = time.perf_counter()
        parsed = urllib.parse.urlsplit(self.path)
        path = urllib.parse.unquote(parsed.path)
        query = {k: v[-1] for k, v in urllib.parse.parse_qs(parsed.query).items()}
        status = 200
        try:
            if path.startswith(API_PREFIX) or path == "/api":
                status = self._route_api(method, path, query)
            elif path.startswith("/shots/"):
                status = self._serve_shot(path[len("/shots/"):])
            else:
                status = self._serve_static(path)
        except ApiError as exc:
            status = exc.status
            self._error(exc.status, exc.message)
        except BrokenPipeError:
            status = 499
        except Exception as exc:                       # 兜底：任何未捕获异常都要带堆栈进日志
            status = 500
            traceback.print_exc()
            self._error(500, f"服务器内部错误：{exc}")
        finally:
            ms = (time.perf_counter() - started) * 1000
            print(f"  {time.strftime('%H:%M:%S')}  {method:<6} {status}  {ms:7.1f}ms  {path}",
                  flush=True)

    def _route_api(self, method: str, path: str, query: dict) -> int:
        body = {}
        length = int(self.headers.get("Content-Length") or 0)
        if length > 0:
            raw = self.rfile.read(length)
            try:
                body = json.loads(raw.decode("utf-8")) if raw else {}
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise ApiError(400, "请求体不是合法 JSON")
            if not isinstance(body, dict):
                raise ApiError(400, "请求体必须是 JSON 对象")
        ctx = {**STATE, "query": query}
        result = dispatch(STATE["db"], method, path, query, body, ctx)
        self._json({"ok": True, "data": result})
        return 200

    def _serve_static(self, path: str) -> int:
        rel = "index.html" if path in ("", "/") else path.lstrip("/")
        target = (WEB_ROOT / rel).resolve()
        if not target.is_relative_to(WEB_ROOT.resolve()):
            self._error(404, "资源不存在")
            return 404
        if not target.is_file():
            # 前端是单页应用：未知路径回落到 index.html（hash 路由不依赖服务端）
            target = (WEB_ROOT / "index.html").resolve()
            if not target.is_relative_to(WEB_ROOT.resolve()) or not target.is_file():
                self._error(404, "前端文件缺失")
                return 404
        ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "image/svg+xml"):
            ctype += "; charset=utf-8"
        self._send(200, target.read_bytes(), ctype)
        return 200

    def _serve_shot(self, rel: str) -> int:
        shots_dir = STATE["shots_dir"]
        target = (shots_dir / rel).resolve()
        if not target.is_relative_to(shots_dir.resolve()) or not target.is_file():
            self._error(404, f"画面不存在：{rel}")
            return 404
        ctype = mimetypes.guess_type(str(target))[0] or "image/jpeg"
        data = target.read_bytes()
        self._send(200, data, ctype)
        return 200


def parse_args(argv: list[str]) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="MyAve Studio Web 控制台后端")
    p.add_argument("--host", default="127.0.0.1", help="监听地址，默认只监听本机回环")
    p.add_argument("--port", type=int, default=7788, help="监听端口，默认 7788")
    p.add_argument("--db", default=None, help="库文件路径，默认 <仓库>/db/myave.db")
    p.add_argument("--shots", default=None, help="画面目录，默认 <仓库>/mygo/out/shots")
    p.add_argument("--port-tries", type=int, default=20, help="端口被占用时向后顺延的次数")
    p.add_argument("--open", action="store_true", help="启动后自动打开浏览器")
    return p.parse_args(argv)


def pick_server(host: str, port: int, tries: int, handler) -> ThreadingHTTPServer:
    last: Exception | None = None
    for i in range(max(1, tries)):
        try:
            return ThreadingHTTPServer((host, port + i), handler)
        except OSError as exc:
            last = exc
            if exc.errno not in (10048, 98, 48):      # Windows / Linux / macOS 的"端口占用"
                raise
    raise SystemExit(f"端口 {port}~{port + tries - 1} 都被占用：{last}")


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    db_path = resolve_db_path(args.db)
    shots_dir = resolve_shots_dir(args.shots)

    try:
        db = Database(db_path)
    except FileNotFoundError as exc:
        print(f"[FATAL] {exc}", file=sys.stderr)
        print("        先跑 python db/migrate.py + seed 脚本建库，或用 --db 指定库文件。", file=sys.stderr)
        return 2

    STATE.update({"db": db, "shots_dir": shots_dir, "version": VERSION})
    httpd = pick_server(args.host, args.port, args.port_tries, Handler)
    host, port = httpd.server_address[0], httpd.server_address[1]
    url = f"http://{host}:{port}/"

    print("=" * 62)
    print(f"  MyAve Studio · Web 控制台  v{VERSION}")
    print(f"  库文件  {db_path}")
    print(f"  画面库  {shots_dir}{'' if shots_dir.exists() else '   (缺失，画面将显示占位)'}")
    print(f"  访问    {url}")
    print("  Ctrl+C 停止")
    print("=" * 62, flush=True)

    if args.open:
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n  已停止。")
    finally:
        httpd.server_close()
        db.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
