"""Build the Windows download ZIP from electron-builder's unpacked application."""
import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]


def add_tree(archive, directory, prefix):
    for path in sorted(directory.rglob("*")):
        if path.is_file() and "__pycache__" not in path.parts:
            archive.write(path, prefix + path.relative_to(directory).as_posix())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--app", type=Path, default=REPO / "apps/desktop/release/win-unpacked")
    parser.add_argument("--python-zip", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("MyAve-Studio-Windows-x64.zip"))
    args = parser.parse_args()
    if not (args.app / "MyAve Studio.exe").is_file():
        parser.error("Build the Windows unpacked application first: npm run dist:dir")
    with ZipFile(args.python_zip) as runtime:
        files = runtime.infolist()
        if not {"python.exe", "LICENSE.txt"} <= {file.filename for file in files}:
            parser.error("Use a Windows x64 Python embeddable ZIP")
        if any(Path(file.filename).name != file.filename or ":" in file.filename for file in files):
            parser.error("Unexpected archive paths in the Python runtime ZIP")
        with ZipFile(args.output, "w", ZIP_DEFLATED, compresslevel=3) as archive:
            archive.write(REPO / "README.md", "README.md")
            archive.write(HERE / "launch.py", "launch.py")
            for name in ("Start-Desktop.cmd", "Start-Web-Console.cmd"):
                archive.write(HERE / name, name)
            add_tree(archive, args.app, "app/")
            add_tree(archive, REPO / "apps/webconsole/server", "web-console/server/")
            add_tree(archive, REPO / "apps/webconsole/web", "web-console/web/")
            for file in files:
                archive.writestr("runtime/" + file.filename, runtime.read(file))


if __name__ == "__main__":
    main()
