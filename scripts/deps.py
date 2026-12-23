"""Fetch only build inputs. SHA-256 is checked before extraction."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile

root = Path(__file__).resolve().parents[1] / "deps"
root.mkdir(exist_ok=True)


def fetch(dest, url, sha):
    target = root / dest
    marker = root / (dest + ".sha256")
    if target.exists() and marker.exists() and marker.read_text() == sha:
        return
    if target.exists():
        raise SystemExit(f"Revisa o retira la dependencia previa {target}")
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        file = Path(tmp) / "input"
        subprocess.run(["curl", "-fsSL", "--retry", "3", "--proto", "=https",
                        "--proto-redir", "=https", url, "-o", str(file)], check=True)
        with file.open("rb") as src:
            if hashlib.file_digest(src, "sha256").hexdigest() != sha:
                raise ValueError(f"Hash inesperado en {dest}")
        if dest.endswith(".h"):
            file.rename(target)
        elif dest == "wv":
            with zipfile.ZipFile(file) as z:
                for name in z.namelist():
                    if name.startswith("build/native/include/") or name.endswith("LICENSE.txt"):
                        z.extract(name, target)
        else:
            with tarfile.open(file) as archive:
                archive.extractall(tmp, filter="data")
            next(p for p in Path(tmp).iterdir() if p.is_dir()).rename(target)
        marker.write_text(sha)


fetch("llama", "https://codeload.github.com/ggml-org/llama.cpp/tar.gz/342d6125bcda31f8bbda5df4a74afcf4b2d8c681",
      "318b07b0667594706c2043d6c5b0c0bd31a11948662ca6652a5d33c99d0b991d")
fetch("picosha2.h", "https://raw.githubusercontent.com/okdshin/PicoSHA2/v1.0.1/picosha2.h",
      "b13c180161ffac8d0adc81e033e493c409457c4d1258ab9781ac80579ba3bdd8")
if os.name == "nt" or "--windows" in sys.argv:
    fetch("web", "https://codeload.github.com/webview/webview/tar.gz/refs/tags/0.12.0",
          "e2c8d0bed3fcd13e624074448b7d3b1d0b0d03546a15839f17ee0013f2cba1db")
    fetch("wv", "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg",
          "ef128016dd1e51c59178c827ed5b8aa3322c57afa8675d930f8109505542ad74")
