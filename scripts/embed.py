"""Bundle a self-contained web view and driver. No network requests on startup."""
from pathlib import Path
import argparse
import json

root = Path(__file__).resolve().parents[1]
ui = root / "ui"
deps = root / "deps"
parser = argparse.ArgumentParser()
parser.add_argument("out", type=Path)
parser.add_argument("--windows", action="store_true")
args = parser.parse_args()
args.out.mkdir(parents=True, exist_ok=True)


def read(path):
    return path.read_text(encoding="utf-8-sig")


licenses = [read(root / "LICENSE"), read(deps / "llama/LICENSE"),
            read(deps / "llama/licenses/LICENSE-jsonhpp"),
            read(deps / "picosha2.h").split("*/")[0]]
if args.windows:
    licenses.extend([read(deps / "web/LICENSE"), read(deps / "wv/LICENSE.txt")])
notice = json.dumps("\n\n".join(licenses)).replace("<", r"\u003c")
html = read(ui / "index.html").replace("/* STYLE */", read(ui / "style.css"))
html = html.replace("/* LOGIC */", f"window.lfLicenses={notice};\n" + read(ui / "logic.js"))
scripts = "\n;\n".join(read(ui / (part + ".js")) for part in ("app", "training", "events"))
html = html.replace("/* APP */", scripts)
(args.out / "index.html").write_bytes(html.encode())


def embed(name, text):
    data = text.encode("utf-8")
    lines = [",".join(str(byte) for byte in data[i:i+32]) for i in range(0, len(data), 32)]
    return ("static const unsigned char " + name + "_data[]={\n" + ",\n".join(lines)
            + ",0};\nstatic const char* " + name + "=(const char*)" + name + "_data;\n")


output = embed("html_source", html)
if args.windows:
    output += embed("worker_source", read(root / "trainer/worker.py"))
(args.out / "assets.hpp").write_text(output, encoding="ascii")
