"""Bundle the default speaker and generate the mobile voice catalog."""

import argparse
import hashlib
import json
import shutil
import runpy
from importlib.metadata import distribution
from pathlib import Path
from zipfile import ZipFile

import onnx
from onnx import helper, TensorProto
from sea_g2p import G2P
import unicodedata

ROOT = Path(__file__).resolve().parents[1] / "src-tauri"
OUTPUT = ROOT / "target/android-vina-support/speech"

DEFAULT = runpy.run_path(str(ROOT.parent / "scripts/prepare-default-voice.py"))
INT8 = DEFAULT["INT8"]
SDK = {
    "url": "https://files.pythonhosted.org/packages/14/c4/c70748f8bd576f0938ca7c409f1d0423de19102f4dea0d4dbf0ff564da41/vieneu-3.8.7-py3-none-any.whl",
    "bytes": 2655899,
    "sha256": "bc117105dc0206fa61132a777def858c917044c830509e17c80123c76dbf36e2",
    "path": "presets.zip",
}


def files(name):
    path = "zero-tts/model.json" if name == "zero" else f"vieneu/{name}.json"
    manifest = json.loads((ROOT / path).read_bytes())
    for item in manifest["files"]:
        remote = item["path"]
        if name == "codec" and ("encode" in remote or "decode_full" in remote):
            continue
        if name == "zero" and (remote.endswith("meta.json") and remote.startswith("voices/")):
            continue
        repo = manifest.get("repo", "zeroweight-ai/ZeroTTS")
        revision = manifest["revision"]
        if remote in INT8["files"]:
            repo, revision = INT8["repo"], INT8["revision"]
            item.update(INT8["files"][remote])
        item["url"] = f"https://huggingface.co/{repo}/resolve/{revision}/{remote}"
        item["path"] = remote.removeprefix("onnx_update/")
        yield item


def lexicon():
    # Generate both traditional and modern tone placements. Only the build host
    # needs SEA-G2P. The reader handles punctuation and number expansion itself.
    onsets = [""] + "b c ch d đ g gh gi h k kh l m n ng ngh nh p ph q qu r s t th tr v x".split()
    nuclei = ("a ă â e ê i o ô ơ u ư y ai ao au ay âu ây eo êu ia iê iu iêu oa oă oe "
              "oi ôi ơi oai oao oay oeo ua uă uâ uê uô uy ui uơ uai uây uôi uya uyê uyu "
              "ưa ưi ươ ưu ươi ươu yê yêu oo ôô").split()
    words = set("abcdefghijklmnopqrstuvwxyzđ")
    for onset in onsets:
        for nucleus in nuclei:
            for index in range(len(nucleus)):
                for tone in ("", "\u0300", "\u0301", "\u0303", "\u0309", "\u0323"):
                    vowel = unicodedata.normalize("NFC", nucleus[:index + 1] + tone + nucleus[index + 1:])
                    for coda in ("", "c", "ch", "m", "n", "ng", "nh", "p", "t"):
                        words.add(onset + vowel + coda)
    words = sorted(words)
    engine = G2P(lang="vi")
    phones = engine.convert(words)
    result = dict(zip(words, phones, strict=True))
    sentence = "xin chào thế giới"
    assert " ".join(result[w] for w in sentence.split()) == engine.convert(sentence)
    return json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode()


def projection(destination):
    # Keep Turbo's large per-frame matrix products in ONNX Runtime's CPU kernels.
    def tensor(name, rows, columns):
        return helper.make_tensor_value_info(name, TensorProto.FLOAT, [rows, columns])
    graph = helper.make_graph(
        [helper.make_node("Gemm", ["x", "weights"], ["scores"], transB=1)],
        "projection", [tensor("x", 1, 768), tensor("weights", "n", 768)],
        [tensor("scores", 1, "n")])
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)], ir_version=9)
    onnx.checker.check_model(model)
    onnx.save(model, destination)


def verify_apk(path):
    with ZipFile(path) as apk:
        if any(name.startswith(("assets/speech/default/", "assets/speech/v3nano/", "assets/speech/v3turbo/"))
               for name in apk.namelist()):
            raise ValueError("Unexpected optional model in APK")
        entry = DEFAULT["MICRO"]
        with apk.open("assets/speech/micro/" + entry["path"]) as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != entry["sha256"]:
                raise ValueError("Invalid Vina Micro model in APK")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-apk", type=Path)
    args = parser.parse_args()
    if args.verify_apk:
        verify_apk(args.verify_apk)
        return
    OUTPUT.mkdir(parents=True, exist_ok=True)
    DEFAULT["prepare_micro"](OUTPUT / "micro")
    (OUTPUT / "phones.json").write_bytes(lexicon())
    projection(OUTPUT / "gemm")
    for name in ("LICENSE", "NOTICE", "MOSS-Apache-2.0.txt"):
        shutil.copyfile(ROOT / "zero-tts" / name, OUTPUT / name)
    dist = distribution("sea-g2p")
    for path in dist.files:
        if "licenses" in path.parts and path.name == "LICENSE":
            shutil.copyfile(dist.locate_file(path), OUTPUT / "sea-g2p-LICENSE")
    catalog = {
        "micro": [DEFAULT["MICRO"]],
        "zero": list(files("zero")),
        "v3nano": [*files("nano"), SDK],
        "v3turbo": [*files("turbo"), *files("codec"), SDK],
    }
    for pack, items in catalog.items():
        assert len(set(item["path"] for item in items)) == len(items)
        checksum = hashlib.sha256(json.dumps(items, sort_keys=True).encode()).hexdigest()
        catalog[pack] = {"revision": checksum, "files": items}
        print(pack, sum(item["bytes"] for item in items), "bytes")
    (OUTPUT / "catalog.json").write_text(json.dumps(catalog, indent=2), encoding="utf8")


if __name__ == "__main__":
    main()
