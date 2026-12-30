"""Stage verified offline speech assets for Folio builds."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess

TAURI = Path(__file__).resolve().parents[1] / "src-tauri"
SOURCE = TAURI / "zero-tts"
TARGET = TAURI / "neural-assets/windows/reader-speech/micro"
MICRO = json.loads((TAURI / "vina/micro.json").read_bytes())
INT8 = json.loads((SOURCE / "int8.json").read_bytes())


def valid(path, entry):
    if not path.is_file() or path.stat().st_size != entry["bytes"]:
        return False
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest() == entry["sha256"]


def prepare_micro(destination):
    destination.mkdir(exist_ok=True, parents=True)
    target = destination / MICRO["path"]
    if not valid(target, MICRO):
        temp = target.with_suffix(".part")
        subprocess.run(["curl.exe" if os.name == "nt" else "curl", "--disable", "--fail",
                        "--silent", "--show-error", "--location", "--proto", "=https",
                        "--proto-redir", "=https", "--retry", "2", "--max-filesize",
                        str(MICRO["bytes"]), "-o", str(temp), MICRO["url"]], check=True)
        if not valid(temp, MICRO):
            raise ValueError("Invalid Vina Micro model")
        temp.replace(target)
    for name in ("LICENSE", "NOTICE"):
        shutil.copyfile(TAURI / "vina" / name, destination / name)


if __name__ == "__main__":
    prepare_micro(TARGET)
