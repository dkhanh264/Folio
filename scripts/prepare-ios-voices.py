"""Stage Vina Micro and the Vietnamese alignment model for the signed app bundle."""

import argparse
import hashlib
import json
from pathlib import Path
import plistlib
import shutil
import runpy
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
ALIGNMENT_FILES = [
    "tokens.txt",
    "encoder-epoch-12-avg-8.int8.onnx",
    "decoder-epoch-12-avg-8.onnx",
    "joiner-epoch-12-avg-8.int8.onnx",
]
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


def speaker_assets(destination):
    """Convert just the pinned speaker profiles at build time. No Python runs on iOS."""
    import numpy as np

    mobile = runpy.run_path(str(ROOT.parent / "scripts/prepare-android-voices.py"))
    sdk = mobile["SDK"]
    wheel = download(sdk["url"], CACHE / "vieneu-3.8.7.whl", sdk["sha256"], sdk["bytes"])
    destination.mkdir()
    (destination / "phones.json").write_bytes(mobile["lexicon"]())
    dist = mobile["distribution"]("sea-g2p")
    license_path, = [p for p in dist.files if "licenses" in p.parts and p.name == "LICENSE"]
    shutil.copyfile(dist.locate_file(license_path), destination / "sea-g2p-LICENSE")
    with ZipFile(wheel) as archive:
        for name in ("LICENSE", "NOTICE"):
            (destination / ("vieneu-" + name)).write_bytes(
                archive.read(f"vieneu-3.8.7.dist-info/licenses/{name}"))
        for mode, filename in (("nano", "constants.npz"), ("turbo", "vieneu_v3_heads.npz")):
            folder = destination / ("v3" + mode)
            folder.mkdir()
            profiles = json.loads(archive.read(f"vieneu/assets/voices_v3_{mode}.json"))["presets"]
            entry, = [f for f in mobile["files"](mode) if f["path"] == filename]
            weights = download(entry["url"], CACHE / filename, entry["sha256"], entry["bytes"])
            with np.load(weights, allow_pickle=False) as data:
                if mode == "nano":
                    np.concatenate([data["null_spk"].flatten(), data["null_style"].flatten()]).astype("<f4").tofile(folder / "null.f32")
                    for name, profile in profiles.items():
                        values = np.concatenate([profile["speaker_emb"], np.ravel(profile["style"])])
                        assert values.size == 192 + 50 * 256
                        values.astype("<f4").tofile(folder / (name + ".f32"))
                else:
                    mobile["projection"](folder / "projection.onnx")
                    for name, profile in profiles.items():
                        x = np.asarray(profile["speaker_emb"], dtype=np.float32)
                        y = data["xvec_w"] @ x + data["xvec_b"]
                        z = (y - y.mean()) / np.sqrt(y.var() + data["xvec_ln_eps"])
                        anchor = z * data["xvec_ln_w"] + data["xvec_ln_b"]
                        assert anchor.shape == (768,)
                        (folder / (name + ".json")).write_text(json.dumps(
                            dict(anchor=anchor.tolist(), codes=profile["codes"])), encoding="utf8")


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
        micro = json.loads((ROOT / "vina/micro.json").read_bytes())
        with ipa.open(app + "assets/zero-tts/micro/" + micro["path"]) as asset:
            if hashlib.file_digest(asset, "sha256").hexdigest() != micro["sha256"]:
                raise ValueError("Invalid Vina Micro model in IPA")
        if any(name.startswith(app + "assets/zero-tts/model/") for name in ipa.namelist()):
            raise ValueError("Unexpected bundled ZeroTTS model")
        for name in ALIGNMENT_FILES:
            if ipa.getinfo(app + "assets/zero-tts/vi-align/" + name).file_size <= 0:
                raise ValueError(f"IPA alignment asset is empty: {name}")
        for entry in (VOICE_DIR / "speakers").rglob("*"):
            if entry.is_file():
                name = app + "assets/zero-tts/" + entry.relative_to(VOICE_DIR).as_posix()
                if ipa.getinfo(name).file_size != entry.stat().st_size:
                    raise ValueError(f"Invalid speaker data: {name}")
        ipa.getinfo(app + "Frameworks/SherpaOnnxC.framework/SherpaOnnxC")
        print(f"Verified Vina Micro assets and iPhone device bundle in {path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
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
        runpy.run_path(str(ROOT.parent / "scripts/prepare-default-voice.py"))["prepare_micro"](bundled / "micro")
        alignment_assets(bundled / "vi-align")
        speaker_assets(bundled / "speakers")
        publish(bundled, VOICE_DIR, stage)
    if not args.assets_only:
        prepare_framework()
    size = sum(file.stat().st_size for file in VOICE_DIR.rglob("*") if file.is_file())
    print(f"Staged {size / 1024 ** 2:.0f} MiB of Vina Micro and Vietnamese alignment assets")


if __name__ == "__main__":
    main()
