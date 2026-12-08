"""Stage ZeroTTS and the Vietnamese alignment model for the signed app bundle."""

import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tarfile
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1] / "src-tauri"
SOURCE = ROOT / "zero-tts"
CACHE = ROOT / "neural-assets" / "downloads" / "zerotts"
SHERPA = "https://github.com/k2-fsa/sherpa-onnx/releases/download"
ASR = "sherpa-onnx-zipformer-vi-int8-2025-04-20"
ASR_HASH = "48d0fdc9b3515eb9b00c4dfec2883207ee5ebe5c95b1959e7afce87fc3391938"
XC = "sherpa-onnx-v2.0.3-ios-shared-onnxruntime-static.xcframework.zip"
XC_HASH = "6e35088e42c7ccbacea6377d198cca5e0e05262b11f17c9225af445a5bbb5c5e"
SHERPA_LICENSE_HASH = "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"
XC_DEST = ROOT / "sherpa-onnx.xcframework"
VOICE_DIR = ROOT / "neural-assets" / "ios" / "zero-tts"
INTEGRITY = "folio-verified-model.json"
ALIGNMENT_FILES = [
    "tokens.txt",
    "encoder-epoch-12-avg-8.int8.onnx",
    "decoder-epoch-12-avg-8.onnx",
    "joiner-epoch-12-avg-8.int8.onnx",
]
QUANTIZED = {
    "onnx/text_encoder.onnx",
    "onnx/prefix_step.onnx",
    "onnx/local_frame_decode.onnx",
}


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def download(url, path, sha256, size=None):
    if path.is_file() and digest(path) == sha256:
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    draft = path.with_suffix(path.suffix + ".part")
    # curl also applies its size limit to redirect responses. A small HF
    # redirect can be larger than a voice config or metadata file.
    transfer_limit = max(64 * 1024, size if size is not None else 128 * 1024 * 1024)
    command = [
        "curl", "--disable", "--fail", "--location", "--silent", "--show-error",
        "--retry", "3", "--max-time", "600", "--connect-timeout", "15",
        "--proto", "=https", "--proto-redir", "=https",
        "--max-filesize", str(transfer_limit),
        "--output", str(draft), url,
    ]
    try:
        subprocess.run(command, check=True)
        if (size is not None and draft.stat().st_size != size) or digest(draft) != sha256:
            raise ValueError(f"File verification failed for {url}")
        draft.replace(path)
        return path
    finally:
        draft.unlink(missing_ok=True)


def verify_model(model, original, manifest):
    if manifest["revision"] != original["revision"] or len(manifest["files"]) != len(original["files"]):
        raise ValueError("ZeroTTS model does not match the pinned revision")
    for before, after in zip(original["files"], manifest["files"], strict=True):
        name = before["path"]
        if (name != after["path"]
                or (name not in QUANTIZED and before != after)
                or (name in QUANTIZED and not 0 < after["bytes"] < before["bytes"])):
            raise ValueError(f"Invalid ZeroTTS manifest entry {name}")
        path = model / name
        if path.stat().st_size != after["bytes"] or digest(path) != after["sha256"]:
            raise ValueError(f"Invalid ZeroTTS asset {name}")


def model_assets(model, desktop_model):
    original = json.loads((SOURCE / "model.json").read_bytes())
    revision = original["revision"]
    if desktop_model:
        manifest = json.loads((desktop_model / INTEGRITY).read_bytes())
        verify_model(desktop_model, original, manifest)
        for entry in manifest["files"]:
            path = model / entry["path"]
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(desktop_model / entry["path"], path)
    else:
        manifest = original
        url = f"https://huggingface.co/zeroweight-ai/ZeroTTS/resolve/{revision}"
        for entry in manifest["files"]:
            name = entry["path"]
            asset = download(f"{url}/{name}", CACHE / revision / name, entry["sha256"], entry["bytes"])
            path = model / name
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(asset, path)
        subprocess.run([sys.executable, str(SOURCE / "worker.py"), "quantize", str(model)], check=True)
        for entry in manifest["files"]:
            if entry["path"] in QUANTIZED:
                path = model / entry["path"]
                entry.update(bytes=path.stat().st_size, sha256=digest(path))

    verify_model(model, json.loads((SOURCE / "model.json").read_bytes()), manifest)
    (model / INTEGRITY).write_text(json.dumps(manifest), encoding="utf-8")
    shutil.copyfile(SOURCE / "LICENSE", model / "LICENSE")
    shutil.copyfile(SOURCE / "NOTICE", model / "NOTICE")
    licenses = model / "LICENSES"
    licenses.mkdir()
    shutil.copyfile(SOURCE / "MOSS-Apache-2.0.txt", licenses / "MOSS-Audio-Tokenizer-Apache-2.0.txt")


def alignment_assets(destination):
    tarball = download(f"{SHERPA}/asr-models/{ASR}.tar.bz2", CACHE / f"{ASR}.tar.bz2", ASR_HASH)
    destination.mkdir()
    with tarfile.open(tarball, "r:bz2") as archive:
        files = set(ALIGNMENT_FILES)
        for member in archive:
            name = member.name.removeprefix(ASR + "/")
            if name not in files or not member.isfile():
                continue
            with archive.extractfile(member) as source, (destination / name).open("wb") as out:
                shutil.copyfileobj(source, out)
            files.remove(name)
            if not files:
                break
    if files:
        raise ValueError(f"Missing alignment assets {sorted(files)}")
    shutil.copyfile(SOURCE / "vi-align-NOTICE.txt", destination / "NOTICE.txt")
    license_file = download(
        "https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.3/LICENSE",
        CACHE / "sherpa-onnx-v2.0.3-LICENSE.txt", SHERPA_LICENSE_HASH, 11358,
    )
    shutil.copyfile(license_file, destination / "LICENSE.txt")


def prepare_framework():
    archive = download(f"{SHERPA}/xcframework/{XC}", CACHE / XC, XC_HASH, 33234132)
    with tempfile.TemporaryDirectory(prefix=".sherpa-", dir=ROOT) as tmp:
        stage = Path(tmp)
        # ditto preserves the framework's bundle layout and any symlinks.
        subprocess.run(["ditto", "-x", "-k", str(archive), str(stage)], check=True)
        frameworks = list(stage.rglob("SherpaOnnxC.xcframework"))
        if len(frameworks) != 1:
            raise ValueError("Unexpected SherpaOnnxC XCFramework layout")
        framework = frameworks[0]
        with (framework / "Info.plist").open("rb") as file:
            slices = plistlib.load(file)["AvailableLibraries"]
        if not any(item["SupportedPlatform"] == "ios"
                   and not item.get("SupportedPlatformVariant")
                   and "arm64" in item["SupportedArchitectures"] for item in slices):
            raise ValueError("SherpaOnnxC device framework is missing")
        publish(framework, XC_DEST, stage)
    (ROOT / ".sherpa-onnx-xcframework-version").write_text(XC.removesuffix(".zip"), encoding="utf-8")


def publish(source, destination, stage):
    previous = stage / "previous"
    if destination.exists():
        destination.rename(previous)
    try:
        source.rename(destination)
    except OSError:
        if previous.exists():
            previous.rename(destination)
        raise


def verify_ipa(path):
    with ZipFile(path) as ipa:
        plist, = [name for name in ipa.namelist() if name.count("/") == 2
                  and name.startswith("Payload/") and name.endswith(".app/Info.plist")]
        app = plist.removesuffix("Info.plist")
        info = plistlib.loads(ipa.read(plist))
        if "iPhoneOS" not in info.get("CFBundleSupportedPlatforms", []):
            raise ValueError("Expected an iPhone device IPA")
        model = app + "assets/zero-tts/model/"
        manifest = json.loads(ipa.read(model + INTEGRITY))
        staged = json.loads((VOICE_DIR / "model" / INTEGRITY).read_bytes())
        if manifest != staged:
            raise ValueError("IPA model manifest differs from staged model")
        for entry in manifest["files"]:
            with ipa.open(model + entry["path"]) as asset:
                if hashlib.file_digest(asset, "sha256").hexdigest() != entry["sha256"]:
                    raise ValueError(f"IPA includes invalid ZeroTTS asset {entry['path']}")
        for name in ALIGNMENT_FILES:
            if ipa.getinfo(app + "assets/zero-tts/vi-align/" + name).file_size <= 0:
                raise ValueError(f"IPA alignment asset is empty: {name}")
        ipa.getinfo(app + "Frameworks/SherpaOnnxC.framework/SherpaOnnxC")
        print(f"Verified ZeroTTS assets and iPhone device bundle in {path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--desktop-model", type=Path, help="Reuse a verified Folio INT8 model directory")
    parser.add_argument("--assets-only", action="store_true", help="Skip the Xcode framework on a desktop test host")
    parser.add_argument("--verify-ipa", type=Path, help="Verify the resulting device IPA contents")
    args = parser.parse_args()
    if args.verify_ipa:
        verify_ipa(args.verify_ipa)
        return
    if not args.assets_only and sys.platform != "darwin":
        parser.error("Framework packaging requires macOS")
    VOICE_DIR.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".zero-tts-", dir=VOICE_DIR.parent) as tmp:
        stage = Path(tmp)
        bundled = stage / "zero-tts"
        bundled.mkdir()
        model_assets(bundled / "model", args.desktop_model)
        alignment_assets(bundled / "vi-align")
        publish(bundled, VOICE_DIR, stage)
    if not args.assets_only:
        prepare_framework()
    size = sum(file.stat().st_size for file in VOICE_DIR.rglob("*") if file.is_file())
    print(f"Staged {size / 1024 ** 2:.0f} MiB of ZeroTTS and Vietnamese alignment assets")


if __name__ == "__main__":
    main()
